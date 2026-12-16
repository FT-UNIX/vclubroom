import { cleanup, render, screen, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setDateClock } from "@/shared/lib/dates";
import { ChatMessages, ChatView, MessageRow } from "./ChatView";
import { ChatLayoutProvider } from "./chatLayout";
import { placeMessages } from "./grouping";

beforeEach(() => setDateClock(() => new Date("2026-12-14T12:00:00Z")));   // PT-28: "this year" is 2026 here
afterEach(() => setDateClock(null));

/** A thread's list items without its day and New dividers (CK-3 made them plain list items). */
const messageRows = (list: HTMLElement) => within(list).getAllByRole("listitem").filter((li) => !li.hasAttribute("data-divider"));

afterEach(cleanup);

const dave = { id: "d", login: "dave", displayName: "Dave Costa" };
const items = [
  { id: 1, author: dave, at: "2026-12-08T22:10:00Z", body: "tokens work" },
  { id: 2, author: dave, at: "2026-12-08T22:11:00Z", body: "quotes still break" },
];

function Frame({ hideTabsOnPhone = false, newId }: { hideTabsOnPhone?: boolean; newId?: number }) {
  const placed = placeMessages(items, (m) => ({ id: m.id, authorId: m.author.id, createdAt: m.at }), { firstNewId: newId });
  return (
    <TestRouter>
      <ChatLayoutProvider>{(layout) => (
        <>
          <p data-testid="layout">{layout ? (layout.hideTabsOnPhone ? "chat, no tabs" : "chat") : "page"}</p>
          <ChatView label="Conversation: Dave" hideTabsOnPhone={hideTabsOnPhone} header={<h1>Dave</h1>} footer={<textarea aria-label="Write" />}>
            <ChatMessages placed={placed} keyOf={(m) => m.id}>
              {({ item, first }) => <MessageRow author={item.author} createdAt={item.at} first={first} mine={false}>{item.body}</MessageRow>}
            </ChatMessages>
          </ChatView>
        </>
      )}</ChatLayoutProvider>
    </TestRouter>
  );
}

describe("ChatView (E58-S01)", () => {
  it("switches the app to the full-height layout while it's on screen", () => {
    const { unmount } = render(<Frame hideTabsOnPhone />);
    expect(screen.getByTestId("layout").textContent).toBe("chat, no tabs");
    expect(screen.getByRole("region", { name: "Conversation: Dave" })).toBeTruthy();
    unmount();
  });

  it("shows the name and avatar once per group, and keeps the author for screen readers on the rest", () => {
    render(<Frame />);
    const list = screen.getByRole("list", { name: "Messages" });
    const rows = messageRows(list);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByRole("link", { name: "Dave Costa" })).toBeTruthy();
    expect(within(rows[0]!).getByText("22:10").getAttribute("title")).toBe("Tue 8 Dec, 22:10");
    expect(within(rows[1]!).queryByRole("link")).toBeNull();
    expect(rows[1]!.textContent).toContain("Dave Costa, 22:11");                 // sr-only author, compact time
  });

  it("puts the day and the New divider right above their messages", () => {
    render(<Frame newId={2} />);
    // CK-3: plain list items whose text is read, not separators
    const dividers = [...screen.getByRole("list", { name: "Messages" }).querySelectorAll("[data-divider]")];
    expect(dividers.map((d) => d.getAttribute("data-divider"))).toEqual(["day", "new"]);
    expect(screen.getByRole("heading", { name: "New messages" })).toBeTruthy();             // F1347-2: H jumps there
    expect(dividers[1]!.nextElementSibling?.textContent).toContain("quotes still break");
  });

  it("calls my own messages You", () => {
    render(<TestRouter><ul><MessageRow author={dave} createdAt={items[0]!.at} first mine>hi</MessageRow></ul></TestRouter>);
    expect(screen.getByRole("link", { name: "You" }).getAttribute("href")).toBe("/u/dave");
  });

describe("a message that wasn't sent (PT-12)", () => {
  const failed = (error: string) => render(<TestRouter><ul>
    <MessageRow author={dave} first mine status={{ error, onRetry: () => {}, onDiscard: () => {} }}>hi</MessageRow>
  </ul></TestRouter>);

  it("shows why, in the words it was given (MG-1: usePendingSends stores failureText's)", () => {
    failed("You're offline. We'll try again when you're back.");
    const line = screen.getByText(/^Not sent\./).closest("p")!;
    expect(line.textContent).toMatch(/^Not sent\. You're offline\./);
    expect(screen.queryByRole("alert")).toBeNull();                                // CK-2: the row isn't live
  });

  it("says just Not sent when there are no words", () => {
    failed("");
    expect(screen.getByText(/^Not sent\./).closest("p")!.textContent).toMatch(/^Not sent\.Try again/);
  });
});
});
