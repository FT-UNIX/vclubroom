import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { Link } from "@/shared/navigation";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { BottomTabs } from "./BottomTabs";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));
let unread = 0;
vi.mock("@/features/conversations", () => ({ useUnreadConversations: () => unread }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  sessionStorage.clear();
  unread = 0;
});

function renderAt(path: string, received: unknown[] = []) {
  vi.mocked(api.GET).mockResolvedValue({ data: { received, sent: [] } } as never);
  const page = <><BottomTabs /><Link to="/calendar">away</Link><Link to="/people/following">following</Link></>;
  render(<QueryClientProvider client={new QueryClient()}><TestRouter url={path}>{page}</TestRouter></QueryClientProvider>);
}

const community = () => within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: /^Community/ });

describe("the phone's bottom tabs (E59-S03)", () => {
  it("keep Community the forum only: not current on /people, always linking /community (PM-7)", () => {
    sessionStorage.setItem("community-section", "/people/following");
    renderAt("/people/requests");
    expect(community().getAttribute("aria-current")).toBeNull();
    expect(community().getAttribute("href")).toBe("/community");
  });

  it("keep Clubs current on a club's pages, one tab current at a time (CB-3)", () => {
    renderAt("/c/robot-lab/events");
    const current = screen.getAllByRole("link").filter((link) => link.getAttribute("aria-current") === "page");
    expect(current.map((link) => link.getAttribute("href"))).toEqual(["/clubs"]);
  });

  it("mark Messages current on People, which opens from Messages on a phone (PM-5)", () => {
    renderAt("/people/requests");
    const messages = within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: /^Messages/ });
    expect(messages.getAttribute("aria-current")).toBe("page");
  });

  it("turn a stored last section of People into Community's one-time hint, and drop the old key (PM-7)", () => {
    localStorage.clear();
    sessionStorage.setItem("community-section", "/people/following");
    renderAt("/");
    expect(sessionStorage.getItem("community-section")).toBeNull();
    expect(Number(localStorage.getItem("people-moved-hint"))).toBeGreaterThan(0);
    cleanup();
    localStorage.clear();
    sessionStorage.setItem("community-section", "/community");
    renderAt("/");
    expect(localStorage.getItem("people-moved-hint")).toBeNull();
  });

  it("follow the top bar's order, Calendar before Community (PM-1)", () => {
    renderAt("/");
    const names = within(screen.getByRole("navigation", { name: "Main" })).getAllByRole("link").map((link) => link.textContent);
    expect(names).toEqual(["Home", "Clubs", "Calendar", "Community", "Messages"]);
  });

  it("count unread conversations and friend requests on Messages, up to 9+, and nothing on Community (PM-1)", async () => {
    unread = 3;
    renderAt("/", [{ id: "r1" }, { id: "r2" }]);
    const messages = await screen.findByRole("link", { name: "Messages, 3 unread conversations, 2 friend requests" });
    expect(messages.textContent).toBe("Messages5");
    expect(community().textContent).toBe("Community");
    cleanup();
    unread = 0;
    renderAt("/", [{ id: "r1" }]);
    expect(await screen.findByRole("link", { name: "Messages, 1 friend request" })).toBeTruthy();
    cleanup();
    unread = 1;
    renderAt("/", Array.from({ length: 12 }, (_, i) => ({ id: `r${i}` })));
    expect((await screen.findByRole("link", { name: "Messages, 1 unread conversation, 12 friend requests" })).textContent).toBe("Messages9+");
  });

  describe("labels that don't fit (UXM-177: aA zoom and browser zoom keep a 16 px root)", () => {
    const observers: (() => void)[] = [];
    const resize = () => observers.forEach((run) => run());
    let rowWidth = 360;
    let labelWidth = 60;
    beforeEach(() => {
      observers.length = 0;
      vi.stubGlobal("ResizeObserver", class { constructor(run: () => void) { observers.push(run); } observe() {} disconnect() {} });
      Object.defineProperty(HTMLUListElement.prototype, "clientWidth", { configurable: true, get: () => rowWidth });
      Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true,
        get(this: HTMLElement) { return this.parentElement?.hasAttribute("data-tab-ruler") ? labelWidth : 0; } });
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      Reflect.deleteProperty(HTMLUListElement.prototype, "clientWidth");
      Reflect.deleteProperty(HTMLElement.prototype, "offsetWidth");
      rowWidth = 360; labelWidth = 60;
    });
    const label = () => within(screen.getByRole("navigation", { name: "Main" })).getByText("Messages", { selector: "a span" });

    it("hides the labels on screen when one is wider than its tab, keeping the names, and shows them again when there's room", () => {
      renderAt("/");
      expect(label().classList.contains("sr-only")).toBe(false);                         // 72 px needed, 72 px each: fits
      labelWidth = 90;                                                              // zoomed: wider than a fifth
      act(() => resize());
      expect(label().classList.contains("sr-only")).toBe(true);
      expect(screen.getByRole("link", { name: "Messages" })).toBeTruthy();         // still the link's name
      act(() => resize());                                                         // hidden, measured again: no flapping
      expect(label().classList.contains("sr-only")).toBe(true);
      rowWidth = 600;                                                               // rotated to landscape: room again
      act(() => resize());
      expect(label().classList.contains("sr-only")).toBe(false);
    });
  });
});
