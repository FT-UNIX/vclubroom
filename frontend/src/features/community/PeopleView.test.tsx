import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { PeopleView } from "./PeopleView";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));
vi.mock("@/features/auth", () => ({ useMe: () => ({ data: { id: "me" } }) }));
vi.mock("@/features/friends", () => ({
  FriendButton: ({ name }: { name: string }) => <button type="button">Add {name}</button>,
  FollowButton: ({ name }: { name: string }) => <button type="button">Follow {name}</button>,
}));
vi.mock("@/features/conversations", () => ({ MessageButton: () => <button type="button">Message</button> }));

const ana = { id: "u1", login: "ana", displayName: "Ana" };
const rui = { id: "u2", login: "rui", displayName: "Rui" };

function renderView() {
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data:
    path === "/api/presence/active" ? [{ person: ana, presence: { userId: "u1", state: "BUSY", emoji: "📚", text: "Exams" } }]
    : path === "/api/users" ? [rui, { id: "me", login: "me", displayName: "Me" }]
    : path === "/api/presence" ? [{ userId: "u2", state: "AWAY" }] : [] })) as never);
  render(<QueryClientProvider client={new QueryClient()}><TestRouter><PeopleView /></TestRouter></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("PeopleView (E32-S05)", () => {
  it("shows who's around, with presence, status and ways to connect", async () => {
    renderView();
    const active = await screen.findByRole("list", { name: "Active now" });
    expect(within(active).getByRole("link", { name: "Ana" }).getAttribute("href")).toBe("/u/ana");
    expect(within(active).getByRole("img", { name: "Busy" })).toBeTruthy();
    expect(within(active).getByText("📚 Exams")).toBeTruthy();
    expect(within(active).getByRole("button", { name: "Add Ana" })).toBeTruthy();
    expect(within(active).getAllByRole("button", { name: "Message" })).toHaveLength(2);           // full, and the icon for phones
    expect(within(active).getByRole("button", { name: "Follow Ana" })).toBeTruthy();
  });

  it("says who would show when nobody's around (PP-6)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: [] } as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><PeopleView /></TestRouter></QueryClientProvider>);
    expect(await screen.findByText("Nobody's around right now")).toBeTruthy();
    expect(screen.getByText(/^Friends and people in your clubs show here when they're online\./)).toBeTruthy();
  });

  it("says one letter isn't enough yet, and stops saying it at two (SE-2)", async () => {
    renderView();
    const field = screen.getByRole("textbox", { name: "Find people" });
    fireEvent.change(field, { target: { value: "r" } });
    expect(screen.getByText("Type at least 2 letters.")).toBeTruthy();
    fireEvent.change(field, { target: { value: "ru" } });
    expect(screen.queryByText("Type at least 2 letters.")).toBeNull();
  });

  it("finds people by name or login, without buttons for myself", async () => {
    renderView();
    fireEvent.change(screen.getByRole("textbox", { name: "Find people" }), { target: { value: "ru" } });
    expect(await screen.findByRole("link", { name: "Rui" })).toBeTruthy();
    const found = screen.getByRole("list", { name: "People found" });
    expect(await within(found).findByText("Away")).toBeTruthy();                       // the line under the name
    expect(within(found).queryByRole("img", { name: "Away" })).toBeNull();             // R7F-19: the dot isn't read again
    expect(within(found).getAllByRole("button", { name: /Add/ })).toHaveLength(1);              // not for me
    expect(api.GET).toHaveBeenCalledWith("/api/users", { params: { query: { query: "ru", limit: 20 } } });
  });
});
