import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { Link } from "@/shared/navigation";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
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
});
