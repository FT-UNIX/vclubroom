import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useLocation } from "@/shared/navigation";
import { TestRouter } from "@/shared/navigation/testing";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { JoinButton, type JoinableClub } from "./JoinButton";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const open: JoinableClub = { id: "c1", name: "Chess Club", status: "ACTIVE", joinPolicy: "OPEN" };
const visitor = { member: false, owner: false, roles: [], permissions: [] };
const member = { ...visitor, member: true };
const none = { count: 0, first: [] };
let leaving: { rsvps: object; goals: object } = { rsvps: none, goals: none };

/** GET /api/me and my membership; each refetch of the membership returns the next answer in the list. */
function backend(...memberships: object[]) {
  const answers = [...memberships];
  vi.mocked(api.GET).mockImplementation(((path: string) => {
    if (path === "/api/me") return Promise.resolve({ data: { id: "u1", login: "student", admin: false } });
    if (path === "/api/clubs/{clubId}/membership/me") return Promise.resolve({ data: answers.length > 1 ? answers.shift() : answers[0] });
    if (path === "/api/clubs/{clubId}/my-upcoming-rsvps") return Promise.resolve({ data: leaving.rsvps });
    if (path === "/api/clubs/{clubId}/my-goal-progress") return Promise.resolve({ data: leaving.goals });
    return Promise.reject(new Error(`unexpected GET ${path}`));
  }) as never);
}

function Location() {
  const location = useLocation();
  return <p data-testid="location">{location.pathname + location.search}</p>;
}

function renderButton(club: JoinableClub, url = "/c/chess-club") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TestRouter url={url} path="/c/:slug"><><JoinButton club={club} /><Location /></></TestRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  // a leave confirmed in a test that ends before its 10 s goes now, as on leaving the page, not in the next test
  window.dispatchEvent(new Event("pagehide"));
  leaving = { rsvps: none, goals: none };
  cleanup();
  vi.clearAllMocks();
});

describe("JoinButton", () => {
  it("joins an open club in one click", async () => {
    backend(visitor, member);
    vi.mocked(api.POST).mockResolvedValue({ data: { status: "JOINED", membershipId: "m1" } } as never);
    renderButton(open);

    fireEvent.click(await screen.findByRole("button", { name: "Join club" }, { timeout: 3000 }));
    await waitFor(() => expect(vi.mocked(api.POST).mock.calls[0]?.[0]).toBe("/api/clubs/{clubId}/join"));
    expect(await screen.findByRole("button", { name: /Member/ })).toBeTruthy();    // membership refetched
    expect(toast.success).toHaveBeenCalledWith("Welcome to Chess Club!");
  });

  it("sends a request to an approval club, then waits", async () => {
    backend(visitor, { ...visitor, pendingRequest: { id: "r1" } });
    vi.mocked(api.POST).mockResolvedValue({ data: { status: "REQUESTED", requestId: "r1" } } as never);
    renderButton({ ...open, joinPolicy: "APPROVAL" });

    fireEvent.click(await screen.findByRole("button", { name: "Request to join" }, { timeout: 3000 }));
    expect(await screen.findByRole("button", { name: /Request sent/ })).toBeTruthy();
  });

  it("cancels a pending request", async () => {
    backend({ ...visitor, pendingRequest: { id: "r1" } }, visitor);
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    renderButton({ ...open, joinPolicy: "APPROVAL" });

    fireEvent.click(await screen.findByRole("button", { name: /Request sent/ }, { timeout: 3000 }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Cancel request/ }));

    await waitFor(() => expect(vi.mocked(api.DELETE).mock.calls[0]?.[0]).toBe("/api/clubs/{clubId}/join-requests/mine"));
    expect(await screen.findByRole("button", { name: "Request to join" })).toBeTruthy();
    expect(toast.success).toHaveBeenCalledWith("Request cancelled.");
  });

  it("lets a member leave after confirming", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });                         // F392-5: the arrival wait, without waiting
    backend(member, visitor);
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    renderButton(open);

    const menu = await screen.findByRole("button", { name: /Member/ }, { timeout: 3000 });
    fireEvent.click(menu);
    fireEvent.click(await screen.findByRole("menuitem", { name: /Leave club/ }));
    const dialog = await screen.findByRole("dialog");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Leave club")!);
    // LC-2: said with Undo once arrived (no h1 here: after the wait); sent when the 10 s are up
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("You left Chess Club.", expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) })));
    expect(api.DELETE).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();
    await waitFor(() => expect(vi.mocked(api.DELETE).mock.calls[0]?.[0]).toBe("/api/clubs/{clubId}/members/me"));
    expect(await screen.findByRole("button", { name: "Join club" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    vi.useRealTimers();
  });

  it("leaving a hidden club lands on Clubs, not its members-only home (F392-2)", async () => {
    backend(member, visitor);
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TestRouter url="/c/chess-club/s/general/lounge" path="*"><><JoinButton club={{ ...open, slug: "chess-club", hidden: true }} /><Location /></></TestRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /Member/ }, { timeout: 3000 }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Leave club/ }));
    const dialog = await screen.findByRole("dialog");
    vi.useFakeTimers({ shouldAdvanceTime: true });                         // its held leave goes in this test, not the next
    fireEvent.click(Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Leave club")!);
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/clubs"));
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000); });   // the arrival wait (no h1), then the 10 s
    vi.useRealTimers();
  });

  it("leaving from inside a channel lands on the club's home, focused on its heading (#1288)", async () => {
    backend(member, visitor);
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TestRouter url="/c/chess-club/s/general/lounge" path="/c/*">
          <main id="main"><h1>Chess Club</h1><JoinButton club={{ ...open, slug: "chess-club" }} /><Location /></main>
        </TestRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /Member/ }, { timeout: 3000 }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Leave club/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Leave club")!);

    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/c/chess-club"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Chess Club" })));
    expect(toast.success).not.toHaveBeenCalled();                                // heard after the h1, not over it
    // LC-2: the line now carries Undo, so it comes with its options
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("You left Chess Club.", expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) })));
    // its held leave goes in this test, not during the next one's 10 s
    await waitFor(() => expect(api.DELETE).toHaveBeenCalled(), { timeout: 12_000 });
  }, 20_000);

  it("undoing a leave within 10 s sends nothing (LC-2)", async () => {
    backend(member, visitor);
    renderButton(open);
    fireEvent.click(await screen.findByRole("button", { name: /Member/ }, { timeout: 3000 }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Leave club/ }));
    const dialog = await screen.findByRole("dialog");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Leave club")!);
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });          // the arrival wait
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const options = vi.mocked(toast.success).mock.calls.at(-1)![1] as unknown as { action: { onClick: () => void } };
    options.action.onClick();
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();
    expect(api.DELETE).not.toHaveBeenCalled();
  });

  it("leaving an archived club from a channel lands on its home too, which still reads (F392-3, #1206)", async () => {
    backend(member, visitor);
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TestRouter url="/c/chess-club/s/general/lounge" path="/c/*">
          <main id="main"><h1>Chess Club</h1><JoinButton club={{ ...open, slug: "chess-club", status: "ARCHIVED" }} /><Location /></main>
        </TestRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /Member/ }, { timeout: 3000 }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Leave club/ }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("It's archived, so you can't join again unless it's revived.");
    fireEvent.click(Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Leave club")!);

    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/c/chess-club"));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("You left Chess Club.", expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) })));
    expect(screen.queryByRole("button", { name: "Join club" })).toBeNull();      // archived: no way back in from here
  });

  async function confirmLeave() {
    fireEvent.click(await screen.findByRole("button", { name: /Member/ }, { timeout: 3000 }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Leave club/ }));
    const dialog = await screen.findByRole("dialog");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Leave club")!);
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });          // the arrival wait, then the toast
    expect(toast.success).toHaveBeenCalledWith("You left Chess Club.", expect.anything());
  }

  it("says why the last owner couldn't leave, once the held leave fails (LD-3)", async () => {
    backend({ ...member, owner: true });
    vi.mocked(api.DELETE).mockRejectedValue(new ApiError(409, { status: 409, code: "LAST_OWNER", detail: "A club must keep at least one owner." }));
    renderButton(open);
    await confirmLeave();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    vi.useRealTimers();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(
      "Couldn't leave Chess Club. You're its only owner: invite a co-owner or transfer ownership in Settings › Ownership first."));
  });

  it("offers Try again when a held leave fails otherwise (LD-3)", async () => {
    backend(member, visitor);
    vi.mocked(api.DELETE).mockRejectedValueOnce(new Error("offline")).mockResolvedValue({} as never);
    renderButton(open);
    await confirmLeave();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    vi.useRealTimers();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't leave Chess Club.", expect.objectContaining({ action: expect.objectContaining({ label: "Try again" }) })));
    const options = vi.mocked(toast.error).mock.calls.at(-1)![1] as unknown as { action: { onClick: () => void } };
    options.action.onClick();
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledTimes(2));
  });

  it("still sends a held leave after moving to another page in the app (MX-2)", async () => {
    backend(member, visitor);
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    renderButton(open);
    await confirmLeave();
    cleanup();                                                                     // the club's pages are gone
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    vi.useRealTimers();
    await waitFor(() => expect(vi.mocked(api.DELETE).mock.calls[0]?.[0]).toBe("/api/clubs/{clubId}/members/me"));
  });

  it("joins by itself when the page opens with ?intent=join, once", async () => {
    backend(visitor, member);
    vi.mocked(api.POST).mockResolvedValue({ data: { status: "JOINED" } } as never);
    renderButton(open, "/c/chess-club?intent=join");

    await waitFor(() => expect(api.POST).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/c/chess-club"));
    expect(await screen.findByRole("button", { name: /Member/ })).toBeTruthy();
    expect(api.POST).toHaveBeenCalledTimes(1);
  });

  it("keeps a member's menu in an archived club, so they can leave (CM2-7, #1206)", async () => {
    backend(member);
    renderButton({ ...open, status: "ARCHIVED" });
    fireEvent.click(await screen.findByRole("button", { name: /Member/ }, { timeout: 3000 }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Leave club/ }));
    expect((await screen.findByRole("dialog")).textContent).toContain("It's archived, so you can't join again unless it's revived.");
  });

  it("offers nothing on a club that is not active", async () => {
    backend(visitor);
    renderButton({ ...open, status: "ARCHIVED" });

    await waitFor(() => expect(api.GET).toHaveBeenCalledWith("/api/clubs/{clubId}/membership/me", expect.anything()));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("sends the last owner to Ownership with no Leave, and names the owner who stays for a co-owner (R2C-13, F1079-3)", async () => {
    const withOwners = (owners: object[]) => {
      const get = vi.mocked(api.GET).getMockImplementation() as unknown as (path: string, init: unknown) => Promise<unknown>;
      vi.mocked(api.GET).mockImplementation(((path: string, init: unknown) => path === "/api/clubs/{clubId}/member-summary"
        ? Promise.resolve({ data: { memberCount: 3, owners } }) : get(path, init)) as never);
    };
    const leaveDialog = async () => {
      renderButton(open);
      fireEvent.click(await screen.findByRole("button", { name: /Member|Owner/ }, { timeout: 3000 }));
      fireEvent.click(await screen.findByRole("menuitem", { name: /Leave club/ }));
      return screen.findByRole("dialog");
    };
    backend({ ...member, owner: true });
    withOwners([{ id: "u1", login: "student" }]);
    let dialog = await leaveDialog();
    expect(await within(dialog).findByText("You're the only owner of Chess Club")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Leave club" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Go to Ownership" })).toBeTruthy();
    cleanup();

    backend({ ...member, owner: true });
    withOwners([{ id: "u1", login: "student" }, { id: "u9", login: "ada", displayName: "Ada Lovelace" }]);
    dialog = await leaveDialog();
    expect(await within(dialog).findByText(/You'll stop being an owner; Ada Lovelace stays as owner\./)).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Leave club" })).toBeTruthy();
    cleanup();

    backend({ ...member, owner: true });                                   // F424-1: several stay
    withOwners([{ id: "u1", login: "student" }, { id: "u9", login: "ada", displayName: "Ada Lovelace" },
      { id: "u8", login: "bo" }, { id: "u7", login: "cy" }]);
    dialog = await leaveDialog();
    expect(await within(dialog).findByText(/Ada Lovelace and 2 others stay as owners\./)).toBeTruthy();
  });

  it("says what leaving removes, with live counts, and what stays (#985)", async () => {
    const event = (title: string) => ({ eventId: title, title, startsAt: "2026-12-20T18:00:00Z", status: "GOING" });
    async function openDialog() {
      renderButton(open);
      fireEvent.click(await screen.findByRole("button", { name: /Member/ }, { timeout: 3000 }));
      fireEvent.click(await screen.findByRole("menuitem", { name: /Leave club/ }));
      return screen.findByRole("dialog");
    }

    backend(member);                                                            // nothing to lose
    let dialog = await openDialog();
    expect(await within(dialog).findByText("You keep your messages and posts. Direct messages with members stay.")).toBeTruthy();
    await waitFor(() => expect(within(dialog).queryByLabelText("Checking what leaving removes")).toBeNull());
    expect(within(dialog).queryByText(/RSVP|progress/)).toBeNull();
    cleanup();

    leaving = { rsvps: { count: 1, first: [event("Blitz night")] }, goals: { count: 1, first: [{ goalId: "g", title: "Run 5k" }] } };
    backend(member);
    dialog = await openDialog();
    expect(await within(dialog).findByText("Your RSVP to Blitz night is removed (the host sees you're not going).")).toBeTruthy();
    expect(within(dialog).getByText("Your progress on Run 5k is kept for 30 days in case you come back. Badges you earned stay.")).toBeTruthy();
    cleanup();

    leaving = {
      rsvps: { count: 5, first: [event("A"), event("B"), event("C")] },
      goals: { count: 2, first: [{ goalId: "g1", title: "Run 5k" }, { goalId: "g2", title: "Read 3 books" }] },
    };
    backend({ ...member, owner: true });
    dialog = await openDialog();
    expect(await within(dialog).findByText("Your 5 upcoming RSVPs are removed (the hosts see you're not going): A, B, C and 2 more.")).toBeTruthy();
    expect(within(dialog).getByText("Your progress on 2 goals is kept for 30 days in case you come back. Badges you earned stay.")).toBeTruthy();
    expect(within(dialog).getByText(/If you're its only owner, invite a co-owner or transfer ownership in/)).toBeTruthy();
  });
});
