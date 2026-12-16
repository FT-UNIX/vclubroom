import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { lastUndoToast } from "@/shared/ui/undoTesting";
import { ConversationPage } from "./ConversationPage";
import { MessageButton } from "./MessageButton";
import { MessagesPage } from "./MessagesPage";
import { MessagingSettingsForm } from "./MessagingSettingsForm";
import { TestRouter, type TestRouterHandle } from "@/shared/navigation/testing";
import { setSignedInAs } from "@/shared/lib/signedInAs";

/** A thread's list items without its day and New dividers (CK-3 made them plain list items). */
const messageRows = (list: HTMLElement) => within(list).getAllByRole("listitem").filter((li) => !li.hasAttribute("data-divider"));

setSignedInAs("u1");                       // drafts are kept per person (F408-1)

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/shared/realtime/RealtimeProvider", () => ({ useTopic: vi.fn() }));
Element.prototype.scrollIntoView = vi.fn();

const me = { id: "u-ada", login: "ada", displayName: "Ada" };
const bob = { id: "u-bob", login: "bob", displayName: "Bob" };
const conversation = { id: "c1", kind: "DIRECT", people: [bob], unread: 2, lastReadMessageId: 10, canWrite: true,
  lastMessageAt: "2026-12-01T10:00:00Z", lastMessage: { id: 12, conversationId: "c1", author: bob, body: "are you coming?", deleted: false } };
const messages = [
  { id: 10, conversationId: "c1", author: me, body: "hi Bob", createdAt: "2026-12-01T09:00:00Z", deleted: false },
  { id: 11, conversationId: "c1", author: bob, body: "hi Ada", createdAt: "2026-12-01T09:01:00Z", deleted: false },
  { id: 12, conversationId: "c1", author: bob, body: "are you coming?", createdAt: "2026-12-01T09:02:00Z", deleted: false },
];

/** A backend answering by path. */
function backend(answers: Record<string, unknown>) {
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: answers[path] })) as never);
  for (const m of [api.POST, api.PUT, api.PATCH, api.DELETE]) vi.mocked(m).mockResolvedValue({ data: { id: "c1" } } as never);
}

/** The first route is the page under test; the others, and an opened conversation, show where navigation went. */
function renderAt(url: string, [page, ...others]: { path: string; element: React.ReactNode }[], layouts?: React.ReactNode[]) {
  const routes = Object.fromEntries(others.map((route) => [route.path, route.element]));
  if (page!.path !== "/messages/:id") routes["/messages/:id"] = <p>opened conversation</p>;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TestRouter url={url} path={page!.path} routes={routes} layouts={layouts}>{page!.element}</TestRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("conversation list previews (E38-S02)", () => {
  it("says what was sent, and You: for mine", async () => {
    const { preview } = await import("./MessagesPage");
    const img = { kind: "IMAGE" as const };
    expect(preview({ body: "hi", author: me }, "u-ada")).toBe("You: hi");
    expect(preview({ body: "", media: [img, img, img], author: bob }, "u-ada")).toBe("Sent 3 photos");
    expect(preview({ body: "", media: [{ kind: "VIDEO" }], author: bob }, "u-ada")).toBe("Sent a video");
    expect(preview({ body: "", media: [img, { kind: "AUDIO" }], author: me }, "u-ada")).toBe("You: Sent 2 attachments");
  });
});

describe("MessagesPage (E27-S02)", () => {
  it("lists conversations with the other person, the last message and what's unread", async () => {
    backend({ "/api/conversations": [conversation], "/api/me/friends": [] });
    renderAt("/messages", [{ path: "/messages", element: <MessagesPage /> }]);
    const list = await screen.findByRole("list", { name: "Chats" });
    const link = within(list).getByRole("link");
    expect(link.getAttribute("href")).toBe("/messages/c1");
    expect(within(link).getByText("Bob")).toBeTruthy();
    expect(within(link).getByText("are you coming?").tagName).toBe("BDI");     // 36-3: its own direction
    expect(within(link).getByLabelText("2 unread")).toBeTruthy();
  });

  it("shows who said it in a group, never me in a name, and searches from 8 conversations (E58-S06)", async () => {
    const cy = { id: "u-cy", login: "cy", displayName: "Cy Moreira" };
    const groupRow = { id: "g1", kind: "GROUP", people: [bob, cy], unread: 0, lastMessageAt: "2026-12-01T10:00:00Z",
      lastMessage: { id: 30, conversationId: "g1", author: cy, body: "row 3 again", deleted: false } };
    const many = Array.from({ length: 7 }, (_, i) => ({ ...conversation, id: `d${i}`, people: [{ ...bob, id: `u-${i}`, displayName: `Person ${i}` }], unread: 0 }));
    backend({ "/api/conversations": [groupRow, ...many], "/api/me": me, "/api/me/friends": [], "/api/presence": [] });
    renderAt("/messages", [{ path: "/messages", element: <MessagesPage /> }]);
    const list = await screen.findByRole("list", { name: "Chats" });
    const group = within(list).getAllByRole("link")[0]!;
    expect(within(group).getByText("Bob and Cy")).toBeTruthy();
    // 36-3 (#1847): {who}: <bdi>{text}</bdi>, the sender's name isolated too
    const said = within(group).getByText("row 3 again");
    expect(said.tagName).toBe("BDI");
    expect(said.parentElement!.textContent).toBe("Cy: row 3 again");
    expect(within(group).getByText("Cy").tagName).toBe("BDI");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search conversations" }), { target: { value: "person 3" } });
    expect(within(screen.getByRole("list", { name: "Chats" })).getAllByRole("link").map((l) => l.getAttribute("href"))).toEqual(["/messages/d3"]);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search conversations" }), { target: { value: "nobody" } });
    expect(screen.getByText("No conversation matches “nobody”.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));                // MS-2: the way out
    expect((screen.getByRole("searchbox", { name: "Search conversations" }) as HTMLInputElement).value).toBe("");
    expect(await screen.findByRole("list", { name: "Chats" })).toBeTruthy();
  });

  it("asks to pick a conversation in the right pane until one is open (E58-S06)", async () => {
    const { PickConversation } = await import("./MessagesPage");
    backend({ "/api/conversations": [conversation], "/api/me": me, "/api/me/friends": [] });
    renderAt("/messages", [{ path: "/messages", element: <PickConversation /> }], [<MessagesPage key="messages" />]);   // its right pane
    expect(await screen.findByText("Pick a conversation")).toBeTruthy();
    expect(within(await screen.findByRole("list", { name: "Chats" })).getByRole("link").getAttribute("aria-current")).toBeNull();
  });

  it("starts a conversation with a friend from New message", async () => {
    backend({ "/api/conversations": [], "/api/me/friends": [{ person: bob, since: "2026-12-01T09:00:00Z" }] });
    renderAt("/messages", [{ path: "/messages", element: <MessagesPage /> }]);
    // PM-6: a new account's empty state, with a way to people and no Chats label (there's no list)
    expect(await screen.findByText("No conversations yet")).toBeTruthy();
    expect(screen.getByText("Find friends in your clubs, then message them here.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Find people" }).getAttribute("href")).toBe("/people/discover");
    expect(screen.queryByText("Chats")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New message" }));
    const friends = await screen.findByRole("list", { name: "Friends" });
    fireEvent.click(screen.getByRole("button", { name: "Message" }));                              // #1702: nobody chosen yet
    expect(screen.getByRole("alert").textContent).toBe("Choose someone first.");
    fireEvent.click(within(friends).getByRole("checkbox", { name: "Bob" }));
    expect(screen.queryByText("Choose someone first.")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Group name (optional)" })).toBeNull();             // one person: direct
    fireEvent.click(screen.getByRole("button", { name: "Message" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/conversations", { body: { userIds: ["u-bob"], title: undefined } }));
    expect(await screen.findByText("opened conversation")).toBeTruthy();
  });

  it("starts a named group with several friends (E27-S03)", async () => {
    const cy = { id: "u-cy", login: "cy", displayName: "Cy" };
    backend({ "/api/conversations": [], "/api/me/friends": [{ person: bob }, { person: cy }] });
    renderAt("/messages", [{ path: "/messages", element: <MessagesPage /> }]);
    fireEvent.click(await screen.findByRole("button", { name: "New message" }));
    const friends = await screen.findByRole("list", { name: "Friends" });
    fireEvent.click(within(friends).getByRole("checkbox", { name: "Bob" }));
    fireEvent.click(within(friends).getByRole("checkbox", { name: "Cy" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Group name (optional)" }), { target: { value: "Trip" } });
    fireEvent.click(screen.getByRole("button", { name: "Start group" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/conversations", { body: { userIds: ["u-bob", "u-cy"], title: "Trip" } }));
  });
});

describe("ConversationPage (E27-S02)", () => {
  const answers = { "/api/conversations/{conversationId}": conversation, "/api/conversations/{conversationId}/messages": messages, "/api/me": me };

  it("tells me a friend is Busy, with the end the server shares, above the composer of our 1:1 (FC-10, #1190)", async () => {
    const until = new Date(); until.setHours(until.getHours() + 2, 0, 0, 0);
    backend({ ...answers, "/api/presence": [{ userId: "u-bob", state: "BUSY", busyUntil: until.toISOString() }] });
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    expect(await screen.findByText(/^Bob is Busy until .+\. Your message arrives, but their notifications wait until then\.$/)).toBeTruthy();
  });

  it("says nothing of Busy without the end (not allowed to see it, or until turned off)", async () => {
    backend({ ...answers, "/api/presence": [{ userId: "u-bob", state: "BUSY" }] });
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    await screen.findByRole("list", { name: "Messages" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText(/is Busy/)).toBeNull();
  });

  it("marks nothing read while the tab is in the background, and what's there once it's seen (#1084)", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    try {
      backend(answers);
      renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
      await screen.findByRole("list", { name: "Messages" });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(api.PUT).not.toHaveBeenCalledWith("/api/conversations/{conversationId}/read", expect.anything());

      visibility.mockReturnValue("visible");
      act(() => { document.dispatchEvent(new Event("visibilitychange")); });
      await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/conversations/{conversationId}/read",
        { params: { path: { conversationId: "c1" } }, body: { lastSeenMessageId: 12 } }));
    } finally {
      visibility.mockRestore();
    }
  });

  it("shows the messages with a New divider where I had stopped, marks what's shown as read, and sends", async () => {
    backend(answers);
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    const list = await screen.findByRole("list", { name: "Messages" });
    expect(messageRows(list)).toHaveLength(3);
    // E58-S06: a phone shows the conversation on its own, so its name is the h1 (jsdom has no wide screen)
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Bob");
    // E58-S01: the divider is a list item of its own (CK-3), right above the first unread message (11)
    const divider = list.querySelector<HTMLElement>('[data-divider="new"]')!;
    expect(divider.nextElementSibling?.id).toBe("message-11");
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/conversations/{conversationId}/read",
      { params: { path: { conversationId: "c1" } }, body: { lastSeenMessageId: 12 } }));

    fireEvent.change(screen.getByRole("textbox", { name: "Write a message" }), { target: { value: "on my way" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Write a message" }), { key: "Enter" });
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/conversations/{conversationId}/messages",
      { params: { path: { conversationId: "c1" } }, body: { body: "on my way", mediaIds: [], clientNonce: expect.any(String) } }));
  });

  it("keeps each conversation's draft, reply and unsent message to itself, and brings them back (#951, WA-2, #1155)", async () => {
    backend(answers);
    vi.mocked(api.POST).mockImplementation(((path: string) => path.endsWith("/messages")         // only the send fails
      ? Promise.reject(new Error("offline")) : Promise.resolve({ data: {} })) as never);
    let router!: TestRouterHandle;
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TestRouter url="/messages/c2" path="/messages/:id" onReady={(r) => { router = r; }}><ConversationPage /></TestRouter>
      </QueryClientProvider>,
    );
    const box = () => screen.getByRole("textbox", { name: "Write a message" });
    await screen.findByRole("list", { name: "Messages" });               // c2 first: it's cached when we come back,
    await router.navigate("/messages/c1");                                // so the page goes straight to it, no loading
    await screen.findByRole("list", { name: "Messages" });
    fireEvent.change(box(), { target: { value: "for c1 only" } });
    fireEvent.keyDown(box(), { key: "Enter" });                          // fails: stays, marked not sent, with Retry
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
    fireEvent.click(within(screen.getByRole("list", { name: "Messages" })).getAllByRole("button", { name: /reply/i })[0]!);
    fireEvent.change(box(), { target: { value: "half a thought" } });   // a draft, replying to someone

    await router.navigate("/messages/c2");
    await waitFor(() => expect((box() as HTMLTextAreaElement).value).toBe(""));
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();   // c1's failed send isn't c2's to retry
    expect(screen.queryByText("for c1 only")).toBeNull();
    expect(screen.queryByText(/replying to/i)).toBeNull();
    fireEvent.change(box(), { target: { value: "c2's own words" } });

    await router.navigate("/messages/c1");                                // back: all of c1's is there again
    await waitFor(() => expect((box() as HTMLTextAreaElement).value).toBe("half a thought"));
    expect(screen.getByText(/replying to/i)).toBeTruthy();
    expect(screen.getByText("for c1 only")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));      // and Retry still sends to c1
    const toC1 = () => (vi.mocked(api.POST).mock.calls as unknown as [string, { params?: { path?: { conversationId?: string } } }][])
      .filter(([path, init]) => path.endsWith("/messages") && init.params?.path?.conversationId === "c1");
    await waitFor(() => expect(toC1()).toHaveLength(2));

    await router.navigate("/messages/c2");
    await waitFor(() => expect((box() as HTMLTextAreaElement).value).toBe("c2's own words"));
  });

  it("keeps a send that fails while I'm in another conversation, marked not sent, in its own (#1155)", async () => {
    backend(answers);
    let fail!: (e: Error) => void;
    vi.mocked(api.POST).mockImplementation(((path: string) => path.endsWith("/messages")
      ? new Promise((_, reject) => { fail = reject; }) : Promise.resolve({ data: {} })) as never);
    let router!: TestRouterHandle;
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TestRouter url="/messages/c2" path="/messages/:id" onReady={(r) => { router = r; }}><ConversationPage /></TestRouter>
      </QueryClientProvider>,
    );
    const box = () => screen.getByRole("textbox", { name: "Write a message" });
    await screen.findByRole("list", { name: "Messages" });
    await router.navigate("/messages/c1");
    await screen.findByRole("list", { name: "Messages" });
    fireEvent.change(box(), { target: { value: "sent on the way out" } });
    fireEvent.keyDown(box(), { key: "Enter" });                          // still sending when I leave
    await router.navigate("/messages/c2");
    await waitFor(() => expect(screen.queryByText("sent on the way out")).toBeNull());
    fail(new Error("offline"));                                           // fails while c1 is off screen

    await router.navigate("/messages/c1");
    expect(await screen.findByText("sent on the way out")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("replies to a message, shows the quote, and reacts (E38-S01)", async () => {
    const quoted = [...messages.slice(0, 2), { ...messages[2], replyTo: { id: 10, author: me, body: "hi Bob", deleted: false },
      reactionCounts: { "👍": 2 }, myReactions: [] }];
    backend({ ...answers, "/api/conversations/{conversationId}/messages": quoted });
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    const list = await screen.findByRole("list", { name: "Messages" });
    const third = messageRows(list)[2]!;
    expect(within(third).getByRole("button", { name: /You: hi Bob/ })).toBeTruthy();               // the quote; mine reads "You"
    const lost = [{ ...messages[2], replyTo: { id: 1, author: me, body: "long ago", deleted: false } }];
    cleanup();
    backend({ ...answers, "/api/conversations/{conversationId}/messages": lost });
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    expect((await screen.findByTitle("Older message, scroll up to find it")).tagName).toBe("P");  // not loaded: plain text
    cleanup();
    backend({ ...answers, "/api/conversations/{conversationId}/messages": quoted });
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    await screen.findByRole("list", { name: "Messages" });

    fireEvent.click(within(messageRows(screen.getByRole("list", { name: "Messages" }))[2]!).getByRole("button", { name: /👍/ }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/conversation-messages/{messageId}/reactions/{emoji}",
      { params: { path: { messageId: 12, emoji: "👍" } } }));

    fireEvent.click(within(messageRows(screen.getByRole("list", { name: "Messages" }))[1]!).getByRole("button", { name: "Reply" }));
    expect(screen.getByText(/Replying to/)).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Write a message" }), { target: { value: "sure" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Write a message" }), { key: "Enter" });
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/conversations/{conversationId}/messages",
      { params: { path: { conversationId: "c1" } }, body: { body: "sure", replyToId: 11, mediaIds: [], clientNonce: expect.any(String) } }));
    expect(screen.queryByText(/Replying to/)).toBeNull();
  });

  it("shows attachments, and says so in the list when a message is only a picture (E38-S02)", async () => {
    const photo = { id: "m1", kind: "IMAGE", contentType: "image/png", sizeBytes: 10, url: "https://files.example/p.png", name: "Beach day.png" };
    backend({ ...answers, "/api/conversations/{conversationId}/messages": [{ ...messages[2], body: "", media: [photo] }] });
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    const list = await screen.findByRole("list", { name: "Messages" });
    expect(list.querySelector("img")?.getAttribute("src")).toBe("https://files.example/p.png");
    // the file name names it (E62-S01: on the tile that opens the viewer; the picture inside is decorative)
    expect(within(list).getByRole("button", { name: "Open picture 1 of 1: Picture from Bob" })).toBeTruthy();
    cleanup();
    backend({ "/api/conversations": [{ ...conversation, lastMessage: { ...conversation.lastMessage, body: "", media: [photo] } }], "/api/me/friends": [] });
    renderAt("/messages", [{ path: "/messages", element: <MessagesPage /> }]);
    expect(await screen.findByText("Sent a photo")).toBeTruthy();
  });

  it("suggests the group's people after @ and sends the pick as a mention (E38-S03)", async () => {
    const cy = { id: "u-cy", login: "cy", displayName: "Cy Lopes" };
    const group = { ...conversation, kind: "GROUP", title: "Crew", people: [bob, cy] };
    backend({ ...answers, "/api/conversations/{conversationId}": group });
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    const box = await screen.findByRole("combobox", { name: "Write a message" });
    fireEvent.change(box, { target: { value: "hi @lo", selectionStart: 6 } });
    const options = await screen.findByRole("listbox", { name: "People to mention" });
    expect(within(options).getAllByRole("option").map((o) => o.textContent)).toEqual(["Cy Lopes@cy"]);   // display name match
    fireEvent.keyDown(box, { key: "Enter" });                                                         // picks, doesn't send
    expect(api.POST).not.toHaveBeenCalledWith("/api/conversations/{conversationId}/messages", expect.anything());
    await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe("hi @cy "));
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/conversations/{conversationId}/messages",
      { params: { path: { conversationId: "c1" } }, body: { body: "hi <@u-cy>", mediaIds: [], clientNonce: expect.any(String) } }));
  });

  it("lets me edit and delete only my own messages", async () => {
    backend(answers);
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    const list = await screen.findByRole("list", { name: "Messages" });
    expect(within(list).getAllByRole("button", { name: "Edit" })).toHaveLength(1);                  // mine only
    const deleteMine = async () => {                                                               // E58-S03: in the toolbar's menu
      fireEvent.click(within(within(list).getByRole("toolbar", { name: /^Actions for message from you/ })).getByRole("button", { name: "More actions" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    };
    fireEvent.click(within(list).getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Edit your message" }), { target: { value: "hello Bob" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.PATCH).toHaveBeenCalledWith("/api/conversation-messages/{messageId}",
      { params: { path: { messageId: 10 } }, body: { body: "hello Bob" } }));
    await deleteMine();
    expect(within(list).queryByText("hi Bob")).toBeNull();                                         // gone at once, with Undo
    lastUndoToast(toast).undo();
    expect(within(list).getByText("hi Bob")).toBeTruthy();
    await deleteMine();
    expect(api.DELETE).not.toHaveBeenCalled();
    lastUndoToast(toast).expire();
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/conversation-messages/{messageId}", { params: { path: { messageId: 10 } } }));
  });

  it("offers Report on other people's messages only, going to the platform's admins (E27-S04)", async () => {
    backend(answers);
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    const list = await screen.findByRole("list", { name: "Messages" });
    const theirs = within(list).getAllByRole("toolbar", { name: /^Actions for message from Bob/ });
    expect(theirs).toHaveLength(2);                                                                // Bob's two
    fireEvent.click(within(within(list).getByRole("toolbar", { name: /^Actions for message from you/ })).getByRole("button", { name: "More actions" }));
    expect(screen.queryByRole("menuitem", { name: "Report…" })).toBeNull();                         // not mine
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.click(within(theirs[0]!).getByRole("button", { name: "More actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Report…" }));
    expect(await screen.findByText(/The platform's admins will look at it/)).toBeTruthy();
  });

  it("opens on its composer when I open it from here, and like any page on a cold load (FV-3, #1741)", async () => {
    backend(answers);
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    const box = await screen.findByRole("textbox", { name: "Write a message" });
    await screen.findByText("are you coming?");
    expect(document.activeElement).not.toBe(box);                                    // a cold load: the skip links come first
    cleanup();
    const { markOpened } = await import("./openedHere");
    markOpened("c1");                                                                // a row, New message, Message
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    const opened = await screen.findByRole("textbox", { name: "Write a message" });
    await waitFor(() => expect(document.activeElement).toBe(opened));
  });

  it("says the account was deleted when the other person's summary says so (DM-2, #1455, DB-10)", async () => {
    const people = (conversation.people ?? []).map((p) => p.id === "u1" ? p : { id: p.id, login: "", displayName: "", deleted: true });
    backend({ ...answers, "/api/conversations/{conversationId}": { ...conversation, people, canWrite: false } });
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    expect(await screen.findByText("This account was deleted.")).toBeTruthy();
    expect(screen.getAllByText("Deleted account").length).toBeGreaterThan(0);
  });

  it("says when I can't write any more, instead of a composer", async () => {
    backend({ ...answers, "/api/conversations/{conversationId}": { ...conversation, canWrite: false } });
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    expect(await screen.findByText(/You can't send messages here any more/)).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Write a message" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Unblock" })).toBeNull();          // not blocked: the general note
  });

  it("says I blocked them, with Unblock, when that's why I can't write (DP-1, #1739)", async () => {
    backend({ ...answers, "/api/conversations/{conversationId}": { ...conversation, canWrite: false },
      "/api/me/blocks": [{ person: bob, blockedAt: "2026-12-01T08:00:00Z" }] });
    let unblocked!: () => void;
    vi.mocked(api.DELETE).mockReturnValue(new Promise((resolve) => { unblocked = () => resolve({ data: undefined } as never); }) as never);
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    expect(await screen.findByText(/You blocked Bob\. They can't message you or add you to groups\./)).toBeTruthy();
    expect(screen.queryByText(/You can't send messages here any more/)).toBeNull();
    const unblock = screen.getByRole("button", { name: "Unblock" });
    fireEvent.click(unblock);
    await waitFor(() => expect(unblock.getAttribute("aria-busy")).toBe("true"));       // busy, and it keeps focus
    expect(api.DELETE).toHaveBeenCalledWith("/api/me/blocks/{userId}", { params: { path: { userId: "u-bob" } } });
    const asked = vi.mocked(api.GET).mock.calls.length;
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/me/blocks" ? []
      : path === "/api/conversations/{conversationId}" ? conversation : (answers as Record<string, unknown>)[path] })) as never);
    unblocked();
    await waitFor(() => expect(vi.mocked(api.GET).mock.calls.length).toBeGreaterThan(asked));   // the conversation is asked again
    const box = await screen.findByRole("textbox", { name: "Write a message" });               // and can be written to
    await waitFor(() => expect(document.activeElement).toBe(box));                              // MD-1 (#1761): focus there
    const askedAfter = vi.mocked(api.GET).mock.calls.slice(asked).map((call) => (call as unknown[])[0]);
    expect(askedAfter).toContain("/api/conversations/{conversationId}/messages");              // MD-2: the collapsed ones refresh
  });

  it("after Unblock, says their messaging setting if that still stops me, focused, with Add friend (MD-1, MD-3, #1761)", async () => {
    backend({ ...answers, "/api/conversations/{conversationId}": { ...conversation, canWrite: false },
      "/api/me/blocks": [{ person: bob, blockedAt: "2026-12-01T08:00:00Z" }] });
    vi.mocked(api.DELETE).mockResolvedValue({ data: undefined } as never);
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    const unblock = await screen.findByRole("button", { name: "Unblock" });
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/me/blocks" ? []
      : path === "/api/conversations/{conversationId}" ? { ...conversation, canWrite: false }
      : path === "/api/users/{userId}/can-message" ? { allowed: false, reason: "FRIENDS_ONLY" }
      : path === "/api/users/{userId}/friendship" ? { status: "NONE" }
      : (answers as Record<string, unknown>)[path] })) as never);
    fireEvent.click(unblock);
    const line = await screen.findByText(/Bob only gets messages from friends\./);
    expect(screen.queryByText(/You can't send messages here any more/)).toBeNull();
    expect(await screen.findByRole("button", { name: /Add friend/ })).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.contains(line)).toBe(true));           // the note, not the page
  });
});

describe("group invitations (PF-2, #1203)", () => {
  it("shows who invited me, and joins", async () => {
    backend({ "/api/conversations": [], "/api/me": me,
      "/api/conversations/invites": [{ id: "i1", conversationId: "g9", title: "Study 02", invitedBy: { id: "u-ana", login: "ana", displayName: "Ana" } }] });
    vi.mocked(api.POST).mockResolvedValue({ data: { id: "g9" } } as never);
    renderAt("/messages", [{ path: "/messages", element: <MessagesPage /> }]);
    const invite = await screen.findByRole("list", { name: "Invitations" });
    expect(invite.textContent).toContain("Ana invited you to Study 02.");                     // F357-6
    fireEvent.click(within(invite).getByRole("button", { name: "Join" }));
    expect(await screen.findByText("opened conversation")).toBeTruthy();
    expect(api.POST).toHaveBeenCalledWith("/api/conversations/invites/{inviteId}/join", { params: { path: { inviteId: "i1" } } });
  });

  it("says no thanks politely (F357-7)", async () => {
    backend({ "/api/conversations": [], "/api/me": me,
      "/api/conversations/invites": [{ id: "i1", conversationId: "g9", title: "Study 02", invitedBy: { id: "u-ana", login: "ana", displayName: "Ana" } }] });
    vi.mocked(api.POST).mockResolvedValue({ data: {} } as never);
    renderAt("/messages", [{ path: "/messages", element: <MessagesPage /> }]);
    fireEvent.click(within(await screen.findByRole("list", { name: "Invitations" })).getByRole("button", { name: "No thanks" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("You said no thanks to Study 02."));
  });
});

describe("groups (E27-S03)", () => {
  const cy = { id: "u-cy", login: "cy", displayName: "Cy" };
  const dan = { id: "u-dan", login: "dan", displayName: "Dan" };
  const group = { ...conversation, kind: "GROUP", title: "Trip", people: [bob, cy], createdBy: "u-ada", lastReadMessageId: 12 };
  const lines = [...messages, { id: 13, conversationId: "c1", author: me, body: "Ada added Cy", system: true, deleted: false }];

  it("shows account labels in the people list, friends to add, reply quotes, mentions and the mention picker (#489)", async () => {
    const staff = { ...cy, id: "11111111-2222-3333-4444-555555555555", label: "STAFF" as const };     // mention tokens carry a uuid
    const guest = { ...dan, label: "GUEST" as const };
    const said = [{ id: 20, conversationId: "c1", author: bob, body: `ask <@${staff.id}>`, mentions: [staff], createdAt: "2026-12-01T09:03:00Z",
      deleted: false, replyTo: { id: 19, author: staff, body: "ready?", deleted: false } }];
    backend({ "/api/conversations/{conversationId}": { ...group, people: [bob, staff] }, "/api/conversations/{conversationId}/messages": said,
      "/api/me": me, "/api/me/friends": [{ person: guest }] });
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    const list = await screen.findByRole("list", { name: "Messages" });
    expect(within(list).getByTitle("Older message, scroll up to find it").textContent).toContain("Cy: ready?");   // the quote, without the label (findings S3)
    expect(within(list).getByRole("link", { name: "@cy" }).parentElement!.textContent).toBe("ask @cy");       // a mention is just "@cy"
    const box = screen.getByRole("combobox", { name: "Write a message" });
    fireEvent.change(box, { target: { value: "@c", selectionStart: 2 } });
    expect((await screen.findByRole("option", { name: /Cy/ })).textContent).toContain("Cy, Staff");
    fireEvent.click(screen.getByRole("button", { description: /Opens the group.s people/ }));
    expect(within(await screen.findByRole("list", { name: "People" })).getByText((_, el) => el?.tagName === "SPAN" && el.textContent === "Cy, Staff")).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Friends to add" })).getByText((_, el) => el?.tagName === "SPAN" && el.textContent === "Dan, Guest")).toBeTruthy();
  });

  it("shows system lines plainly, and lets whoever started it add, remove and rename", async () => {
    backend({ "/api/conversations/{conversationId}": group, "/api/conversations/{conversationId}/messages": lines, "/api/me": me,
      "/api/me/friends": [{ person: bob }, { person: dan }] });
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    expect(await screen.findByText("Ada added Cy")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { description: /Opens the group.s people/ }));
    const people = await screen.findByRole("list", { name: "People" });
    fireEvent.click(within(people).getByRole("button", { name: "Remove from group: Cy" }));          // GC-1
    const removed = lastUndoToast(toast);                                                            // DC-1: Undo first
    expect(removed.message).toBe("Cy was removed.");
    expect(api.DELETE).not.toHaveBeenCalled();
    removed.expire();
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/conversations/{conversationId}/participants/{userId}",
      { params: { path: { conversationId: "c1", userId: "u-cy" } } }));
    const addable = screen.getByRole("list", { name: "Friends to add" });
    expect(within(addable).queryByText("Bob")).toBeNull();                                           // already in it
    fireEvent.click(within(addable).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/conversations/{conversationId}/participants",
      { params: { path: { conversationId: "c1" } }, body: { userId: "u-dan" } }));
    fireEvent.change(screen.getByRole("textbox", { name: "Group name" }), { target: { value: "Weekend trip" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(api.PATCH).toHaveBeenCalledWith("/api/conversations/{conversationId}",
      { params: { path: { conversationId: "c1" } }, body: { title: "Weekend trip" } }));
  });

  it("offers only the people I may mention, never across a block (#1212)", async () => {
    backend({ "/api/conversations/{conversationId}": { ...group, mentionable: ["u-bob"] }, "/api/conversations/{conversationId}/messages": lines, "/api/me": me });
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    const box = await screen.findByRole("combobox", { name: "Write a message" });
    fireEvent.change(box, { target: { value: "@", selectionStart: 1 } });
    expect(await screen.findByRole("option", { name: /Bob/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Cy/ })).toBeNull();
  });

  it("asks someone who left back instead of adding them, and says so (PF-2, #1203)", async () => {
    backend({ "/api/conversations/{conversationId}": group, "/api/conversations/{conversationId}/messages": lines, "/api/me": me,
      "/api/me/friends": [{ person: dan }] });
    vi.mocked(api.POST).mockResolvedValue({ data: { ...group, invited: [dan] } } as never);
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    fireEvent.click(await screen.findByRole("button", { description: /Opens the group.s people/ }));
    fireEvent.click(within(await screen.findByRole("list", { name: "Friends to add" })).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Dan was invited."));          // F357-6
  });

  it("says why someone can't be added by the server's code, never its words (F357-5)", async () => {
    backend({ "/api/conversations/{conversationId}": group, "/api/conversations/{conversationId}/messages": lines, "/api/me": me,
      "/api/me/friends": [{ person: dan }] });
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    fireEvent.click(await screen.findByRole("button", { description: /Opens the group.s people/ }));
    const add = async () => fireEvent.click(within(await screen.findByRole("list", { name: "Friends to add" })).getByRole("button", { name: "Add" }));
    for (const [code, words] of [
      ["GROUP_ADD_NOT_ALLOWED", "Dan can't be added to this group."],
      ["GROUP_INVITE_PAUSED", "Dan can't be invited to this group right now."],
      ["GROUP_FULL", "A group has at most 20 people."],
    ] as const) {
      vi.mocked(api.POST).mockRejectedValueOnce(new ApiError(409, { status: 409, code, detail: "Dan blocked you." }));
      await add();
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(words, expect.anything()));
    }
  });

  it("warns about someone I blocked in the group, and offers to leave (PF-1, #1203)", async () => {
    const said = [...messages, { id: 14, conversationId: "c1", author: cy, body: "secret", fromBlocked: true, createdAt: "2026-12-01T09:05:00Z", deleted: false }];
    backend({ "/api/conversations/{conversationId}": { ...group, hasBlockedParticipant: true }, "/api/conversations/{conversationId}/messages": said, "/api/me": me });
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    expect((await screen.findByRole("note")).textContent).toContain("Someone you blocked is in this group. They can still see what you write here.");
    expect(await screen.findByText("A message from someone you blocked.")).toBeTruthy();
    expect(screen.queryByText("secret")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Leave group" }));
    expect((await screen.findByRole("dialog")).textContent).toContain("You can rejoin if someone invites you.");
  });

  it("shows a group's picture and description, and lets anyone change them (E38-S04)", async () => {
    const looked = { ...group, description: "Sunday walks", picture: { id: "p1", kind: "IMAGE", url: "https://files.example/g.png" } };
    backend({ "/api/conversations/{conversationId}": looked, "/api/conversations/{conversationId}/messages": lines, "/api/me": me,
      "/api/me/friends": [] });
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }]);
    expect(await screen.findByText(/Sunday walks/)).toBeTruthy();                                   // under the name, after "3 people"
    fireEvent.click(screen.getByRole("button", { description: /Opens the group.s people/ }));
    const box = await screen.findByRole("textbox", { name: "Description" });
    fireEvent.change(box, { target: { value: "Sundays\nat 10\nfrom the gate\nbring water" } });
    expect(box.getAttribute("rows")).toBe("4");                  // #1389 L: the fallback height counts line breaks
    fireEvent.change(box, { target: { value: "Sunday hikes" } });
    fireEvent.click(screen.getByRole("button", { name: "Save description" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/conversations/{conversationId}/description",
      { params: { path: { conversationId: "c1" } }, body: { description: "Sunday hikes" } }));
    expect(screen.getByRole("img", { name: "The group's current picture" })).toBeTruthy();
    fireEvent.click(within(screen.getByRole("group", { name: "Picture" })).getByRole("button", { name: "Remove" }));
    expect(screen.queryByRole("img", { name: "The group's current picture" })).toBeNull();      // DC-1: gone at once, with Undo
    lastUndoToast(toast).expire();
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/conversations/{conversationId}/picture",
      { params: { path: { conversationId: "c1" } }, body: { mediaId: null } }));
  });

  it("offers no Remove to others, and leaves after a confirmation", async () => {
    backend({ "/api/conversations/{conversationId}": { ...group, createdBy: "u-bob" }, "/api/conversations/{conversationId}/messages": lines,
      "/api/me": me, "/api/me/friends": [] });
    renderAt("/messages/c1", [{ path: "/messages/:id", element: <ConversationPage /> }, { path: "/messages", element: <p>all messages</p> }]);
    fireEvent.click(await screen.findByRole("button", { description: /Opens the group.s people/ }));
    expect(within(await screen.findByRole("list", { name: "People" })).queryByRole("button", { name: /^Remove/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Leave group" }));
    fireEvent.click(await screen.findByRole("button", { name: "Leave" }));
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/conversations/{conversationId}/participants/{userId}",
      { params: { path: { conversationId: "c1", userId: "u-ada" } } }));
    expect(await screen.findByText("all messages")).toBeTruthy();
  });
});

describe("MessageButton and Settings › Messaging (E27-S02)", () => {
  it("shows Message only when they'd accept one, and opens our conversation", async () => {
    backend({ "/api/users/{userId}/can-message": { allowed: true } });
    renderAt("/u/bob", [{ path: "/u/:login", element: <MessageButton userId="u-bob" /> }]);
    fireEvent.click(await screen.findByRole("button", { name: "Message" }));
    expect(await screen.findByText("opened conversation")).toBeTruthy();
    cleanup();
    backend({ "/api/users/{userId}/can-message": { allowed: false } });
    renderAt("/u/bob", [{ path: "/u/:login", element: <MessageButton userId="u-bob" /> }]);
    await waitFor(() => expect(api.GET).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Message" })).toBeNull();
  });

  it("on a profile, names the setting that stops my message, and says nothing across a block (FD-5, #1833)", async () => {
    const at = (answer: object) => {
      cleanup();
      backend({ "/api/users/{userId}/can-message": answer });
      renderAt("/u/bob", [{ path: "/u/:login", element: <MessageButton userId="u-bob" name="Bob" explain /> }]);
    };
    at({ allowed: false, reason: "FRIENDS_ONLY" });
    expect(await screen.findByText("Bob only gets messages from friends.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Message/ }).getAttribute("aria-disabled")).toBe("true");
    at({ allowed: false, reason: "NO_SHARED_CLUB" });
    expect(await screen.findByText("Bob only gets messages from friends and people in their clubs.")).toBeTruthy();
    at({ allowed: false, reason: null });                                   // they blocked me: no button, no line
    await waitFor(() => expect(api.GET).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("button", { name: /Message/ })).toBeNull();
    expect(screen.queryByText(/gets messages|can't get messages/)).toBeNull();
  });

  it("turns on messages from club members", async () => {
    backend({ "/api/me/messaging": { fromClubMembers: false } });
    vi.mocked(api.PUT).mockResolvedValue({ data: { fromClubMembers: true } } as never);
    renderAt("/settings", [{ path: "/settings", element: <MessagingSettingsForm /> }]);
    const toggle = await screen.findByRole("switch", { name: "Also let members of my clubs message me" });
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    fireEvent.click(toggle);
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/messaging", { body: { fromClubMembers: true } }));
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
  });
});
