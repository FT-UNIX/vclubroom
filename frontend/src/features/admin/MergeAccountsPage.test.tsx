import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { MergeAccountsPage } from "./MergeAccountsPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const side = (id: string, login: string, extra: object = {}) => ({
  id, login, handle: login, displayName: login.toUpperCase(), password: false, twoFactor: false, role: "USER", status: "ACTIVE", owns: [], ...extra,
});
const keep = side("u-keep", "ana", { password: true });
const dup = side("u-dup", "alopes", { fortyTwoLogin: "alopes" });

function renderPage(preview: (mergeIn: string) => object) {
  vi.mocked(api.GET).mockImplementation(((path: string, init: { params: { query?: { mergeIn?: string; query?: string } } }) => {
    if (path === "/api/admin/users") {
      return Promise.resolve({ data: { items: [{ id: "u-keep", login: "ana", handle: "ana", displayName: "Ana" },
        { id: "u-dup", login: "alopes", handle: "alopes", displayName: "Ana Lopes", fortyTwoLogin: "alopes" }] } });
    }
    return Promise.resolve({ data: preview(init.params.query?.mergeIn ?? "") });
  }) as never);
  vi.mocked(api.POST).mockResolvedValue({ data: { moved: [] } } as never);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TestRouter url="/admin/people/u-keep/merge" path="/admin/people/:id/merge" routes={{ "/admin/people": <p>People list</p> }}><MergeAccountsPage /></TestRouter>
    </QueryClientProvider>,
  );
}

async function pick() {
  fireEvent.change(await screen.findByRole("textbox", { name: "Find the account to merge in" }), { target: { value: "alo" } });
  fireEvent.click(await screen.findByRole("button", { name: /Ana Lopes/ }));
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("MergeAccountsPage", () => {
  it("shows both accounts and the dry run, then merges after the typed name and a reason", async () => {
    renderPage((mergeIn) => mergeIn === "u-keep"
      ? { keep, mergeIn: keep, moves: [], blockers: ["SAME_ACCOUNT"] }
      : {
          keep: { ...keep, owns: [{ key: "POSTS", count: 2, names: [] }] },
          mergeIn: { ...dup, owns: [{ key: "POSTS", count: 12, names: [] }] },
          moves: [
            { key: "POSTS", count: 12, names: [] }, { key: "CLUBS", count: 3, names: [] },
            { key: "CLUBS_BOTH", count: 1, names: ["Chess Club"] }, { key: "RESTRICTIONS", count: 1, names: ["Book Club"] },
            { key: "CONVERSATIONS_BETWEEN", count: 1, names: [] }, { key: "CONVERSATIONS_JOINED", count: 1, names: [] },
            { key: "SIGN_IN_42", count: 1, names: ["alopes"] }, { key: "OLD_LINKS", count: 1, names: ["alopes", "ana"] },
          ],
          blockers: [],
        });
    await pick();

    expect(await screen.findByText(/Moves to @ana:/)).toBeTruthy();
    expect(screen.getByText(/12 posts, 3 clubs/)).toBeTruthy();
    expect(screen.getByText(/Both are in Chess Club/)).toBeTruthy();
    expect(screen.getByText(/removed from Book Club/)).toBeTruthy();
    expect(screen.getByText("Their messages to each other will be deleted.")).toBeTruthy();
    expect(screen.getByText("Conversations with the same person will become one.")).toBeTruthy();
    expect(screen.getByText("Links to @alopes will open @ana's profile.")).toBeTruthy();
    expect(screen.getByText(/can't be undone/)).toBeTruthy();

    const merge = screen.getByRole("button", { name: "Merge @alopes into @ana" });
    fireEvent.click(merge);                                                 // #1702: what's missing, at its field
    expect(screen.getByText("Fill this in.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Reason (only admins see it)"), { target: { value: "T-12" } });
    fireEvent.change(screen.getByLabelText(/to confirm/), { target: { value: "alopes" } });
    fireEvent.click(merge);                                                 // the other account's name doesn't do
    expect(screen.getByText("Type @ana to confirm.")).toBeTruthy();
    expect(api.POST).not.toHaveBeenCalledWith("/api/admin/users/{userId}/merge", expect.anything());
    fireEvent.change(screen.getByLabelText(/to confirm/), { target: { value: "ana" } });
    fireEvent.click(merge);

    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/admin/users/{userId}/merge",
      { params: { path: { userId: "u-keep" } }, body: { mergeInId: "u-dup", confirmLogin: "ana", reason: "T-12" } }));
    expect(await screen.findByText("People list")).toBeTruthy();
  });

  it("wraps two long, similar accounts in full, never cutting them (AP-1)", async () => {
    const longKeep = side("u-keep", "ana.silva.from.the.lisbon.campus", { email: "ana.silva.from.the.lisbon.campus@student.42lisboa.com" });
    const longDup = side("u-dup", "ana.silva.from.the.lisbon.campus2", { email: "ana.silva.from.the.lisbon.campus2@student.42lisboa.com" });
    renderPage(() => ({ keep: longKeep, mergeIn: longDup, moves: [], blockers: [] }));
    await pick();
    for (const text of ["ANA.SILVA.FROM.THE.LISBON.CAMPUS", "ANA.SILVA.FROM.THE.LISBON.CAMPUS2",
      "ana.silva.from.the.lisbon.campus@student.42lisboa.com", "ana.silva.from.the.lisbon.campus2@student.42lisboa.com"]) {
      const element = await screen.findByText(text);
      expect(element.className).not.toMatch(/\btruncate\b/);
      expect(element.className).toContain("wrap-anywhere");
    }
  });

  it("says before any press what's in the way; Merge stays enabled and points at it, sending nothing (AJ-2)", async () => {
    renderPage((mergeIn) => mergeIn === "u-keep"
      ? { keep, mergeIn: keep, moves: [], blockers: ["SAME_ACCOUNT"] }
      : { keep, mergeIn: dup, moves: [], blockers: ["DIFFERENT_42", "MERGE_INTO_ADMIN"] });
    await pick();

    expect(await screen.findByText("This merge can't happen:")).toBeTruthy();
    expect(screen.getByText(/probably different people/)).toBeTruthy();
    expect(screen.getByText("Login methods can't move into an admin account. Close the duplicate account instead.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();                                         // not yet: nothing was pressed
    const mergeButton = screen.getByRole("button", { name: /Merge @/ }) as HTMLButtonElement;
    expect(mergeButton.disabled).toBe(false);
    fireEvent.click(mergeButton);
    const box = await screen.findByRole("alert");
    expect(box.textContent).toContain("This merge can't happen:");
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(api.POST).not.toHaveBeenCalled();
  });
});
