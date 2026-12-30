import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useLocation } from "@/shared/navigation";
import { TestRouter } from "@/shared/navigation/testing";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { JoinButton, type JoinableClub } from "./JoinButton";
import { rememberJoinIntent } from "@/shared/lib/joinIntent";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(() => "left-toast"), error: vi.fn(), dismiss: vi.fn() } }));

const open: JoinableClub = { id: "c1", name: "Chess Club", status: "ACTIVE", joinPolicy: "OPEN" };
const visitor = { member: false, owner: false, roles: [], permissions: [] };
const member = { ...visitor, member: true };
const none = { count: 0, first: [] };
let leaving: { rsvps: object; goals: object } = { rsvps: none, goals: none };
/** The club's owners and size (member-summary), which the leave dialog reads for an owner (LV-1, #1856). */
const ana = { id: "u2", login: "ana", displayName: "Ana" };
let summary: object | "pending" | "fails" = { memberCount: 2, owners: [{ id: "u1", login: "student" }, ana] };

/** GET /api/me and my membership; each refetch of the membership returns the next answer in the list. */
function backend(...memberships: object[]) {
  const answers = [...memberships];
  vi.mocked(api.GET).mockImplementation(((path: string) => {
    if (path === "/api/me") return Promise.resolve({ data: { id: "u1", login: "student", admin: false } });
    if (path === "/api/clubs/{clubId}/membership/me") return Promise.resolve({ data: answers.length > 1 ? answers.shift() : answers[0] });
    if (path === "/api/clubs/{clubId}/my-upcoming-rsvps") return Promise.resolve({ data: leaving.rsvps });
    if (path === "/api/clubs/{clubId}/my-goal-progress") return Promise.resolve({ data: leaving.goals });
    if (path === "/api/clubs/{clubId}/member-summary") {
      if (summary === "pending") return new Promise(() => {});                 // still on its way
      if (summary === "fails") return Promise.reject(new ApiError(500, { status: 500 } as never));
      return Promise.resolve({ data: summary });
    }
    return Promise.reject(new Error(`unexpected GET ${path}`));
  }) as never);
}

function Location() {
  const location = useLocation();
  return <p data-testid="location">{location.pathname + location.search}</p>;
}

function renderButton(club: JoinableClub, url = "/c/chess-club", path = "/c/:slug") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TestRouter url={url} path={path}><><JoinButton club={club} /><Location /></></TestRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  // a leave confirmed in a test that ends before its 10 s goes now, as on leaving the page, not in the next test
  window.dispatchEvent(new Event("pagehide"));
  leaving = { rsvps: none, goals: none };
  summary = { memberCount: 2, owners: [{ id: "u1", login: "student" }, ana] };
  cleanup();
  vi.clearAllMocks();
});

describe("JoinButton", () => {
  it("tells someone blocked from the club they can't join, with no Join (AM-8, #1142)", async () => {
    backend({ ...visitor, blocked: true });
    renderButton(open);
    expect(await screen.findByText("You can't join Chess Club.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Join/ })).toBeNull();
  });

  it("offers a visitor Log in to join only on a club that can be joined (#1616)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => path === "/api/me"
      ? Promise.reject(new ApiError(401, { status: 401, code: "UNAUTHENTICATED" })) : Promise.reject(new Error(`unexpected GET ${path}`))) as never);
    renderButton(open);
    expect(await screen.findByRole("link", { name: "Log in to join" })).toBeTruthy();
    cleanup();
    for (const status of ["ARCHIVED", "PENDING_REVIEW"]) {
      renderButton({ ...open, status });
      await waitFor(() => expect(api.GET).toHaveBeenCalledWith("/api/me"));
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.queryByRole("link", { name: "Log in to join" })).toBeNull();
      cleanup();
    }
  });

  it("joins an open club in one click", async () => {
    backend(visitor, member);
    vi.mocked(api.POST).mockResolvedValue({ data: { status: "JOINED", membershipId: "m1" } } as never);
    renderButton(open);

    fireEvent.click(await screen.findByRole("button", { name: "Join club" }, { timeout: 3000 }));
    await waitFor(() => expect(vi.mocked(api.POST).mock.calls[0]?.[0]).toBe("/api/clubs/{clubId}/join"));
    const memberButton = await screen.findByRole("button", { name: /Member/ });    // membership refetched
    expect(toast.success).toHaveBeenCalledWith("Joined Chess Club.");   // AX-8
    await waitFor(() => expect(document.activeElement).toBe(memberButton));         // A2-25: focus follows the swap
  });

  it("asks to join an open club after a moderation removal (mustAsk, #1519)", async () => {
    backend({ ...visitor, mustAsk: true });
    renderButton(open);
    expect(await screen.findByRole("button", { name: "Ask to join" }, { timeout: 3000 })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Join club" })).toBeNull();
  });

  it("says when someone can ask again, by the button, after a declined request (JOIN_REQUEST_TOO_SOON, #1519)", async () => {
    backend(visitor);
    vi.mocked(api.POST).mockRejectedValueOnce(new ApiError(409, { status: 409, code: "JOIN_REQUEST_TOO_SOON",
      detail: "Chess Club didn't accept your last request. You can ask again on 21 Dec." } as never));
    renderButton({ ...open, joinPolicy: "APPROVAL" });
    fireEvent.click(await screen.findByRole("button", { name: "Ask to join" }, { timeout: 3000 }));
    expect((await screen.findByRole("status")).textContent).toBe("Chess Club didn't accept your last request. You can ask again on 21 Dec.");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("sends a request to an approval club, then waits", async () => {
    backend(visitor, { ...visitor, pendingRequest: { id: "r1" } });
    vi.mocked(api.POST).mockResolvedValue({ data: { status: "REQUESTED", requestId: "r1" } } as never);
    renderButton({ ...open, joinPolicy: "APPROVAL" });

    fireEvent.click(await screen.findByRole("button", { name: "Ask to join" }, { timeout: 3000 }));
    expect(await screen.findByRole("button", { name: /Request sent/ })).toBeTruthy();
  });

  it("cancels a pending request", async () => {
    backend({ ...visitor, pendingRequest: { id: "r1" } }, visitor);
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    renderButton({ ...open, joinPolicy: "APPROVAL" });

    fireEvent.click(await screen.findByRole("button", { name: /Request sent/ }, { timeout: 3000 }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Cancel request/ }));

    await waitFor(() => expect(vi.mocked(api.DELETE).mock.calls[0]?.[0]).toBe("/api/clubs/{clubId}/join-requests/mine"));
    expect(await screen.findByRole("button", { name: "Ask to join" })).toBeTruthy();
    expect(toast.success).toHaveBeenCalledWith("Request cancelled.");
  });

  it("gives focus back to the Member menu when the leave dialog is closed with Stay (F1556-2)", async () => {
    backend(member);
    renderButton(open);
    const menu = await screen.findByRole("button", { name: /Member/ }, { timeout: 3000 });
    fireEvent.click(menu);
    fireEvent.click(await screen.findByRole("menuitem", { name: /Leave club/ }));
    const dialog = await screen.findByRole("dialog", {}, { timeout: 3000 });
    fireEvent.click(Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Stay")!);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: /Member/ })));
  });

  it("lets a member leave after confirming", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });                         // F392-5: the arrival wait, without waiting
    backend(member, visitor);
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    renderButton(open);

    const menu = await screen.findByRole("button", { name: /Member/ }, { timeout: 3000 });
    fireEvent.click(menu);
    fireEvent.click(await screen.findByRole("menuitem", { name: /Leave club/ }));
    await screen.findByRole("dialog");
    // an owner's dialog offers Leave once it knows another owner stays (LV-1)
    // the owner's dialog is replaced once the owners are known (1856-1): look again on the screen
    const leaveButton = await screen.findByRole("button", { name: "Leave club" }, { timeout: 3000 });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(leaveButton);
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
    // #1738: the toast must come after the h1 has focus; noted the moment focus lands, not when a poll next looks
    const heading = screen.getByRole("heading", { name: "Chess Club", hidden: true });   // behind the open dialog
    let toastsWhenFocused = -1;
    heading.addEventListener("focus", () => { if (toastsWhenFocused < 0) toastsWhenFocused = vi.mocked(toast.success).mock.calls.length; });
    fireEvent.click(Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Leave club")!);

    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/c/chess-club"));
    // #1654: focus moves once the leave dialog has gone. Under a full suite's load its closing can outlast a short
    // wait, and arriveThenSay then focuses after its 5 s fallback: so wait for the dialog to go, then past that fallback
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), { timeout: 6_000 });
    await waitFor(() => expect(document.activeElement).toBe(heading), { timeout: 6_000 });
    expect(toastsWhenFocused).toBe(0);                                           // heard after the h1, not over it
    // LC-2: the line now carries Undo, so it comes with its options
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("You left Chess Club.", expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) })));
    // its held leave (a real 10 s timer, LEAVE_UNDO_MS) goes in this test, not during the next one's; room for load
    await waitFor(() => expect(api.DELETE).toHaveBeenCalled(), { timeout: 15_000 });
  }, 30_000);

  it("undoing a leave within 10 s sends nothing (LC-2)", async () => {
    backend(member, visitor);
    renderButton(open);
    fireEvent.click(await screen.findByRole("button", { name: /Member/ }, { timeout: 3000 }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Leave club/ }));
    await screen.findByRole("dialog");
    // an owner's dialog offers Leave once it knows another owner stays (LV-1)
    // the owner's dialog is replaced once the owners are known (1856-1): look again on the screen
    const leaveButton = await screen.findByRole("button", { name: "Leave club" }, { timeout: 3000 });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(leaveButton);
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
    await screen.findByRole("dialog");
    // an owner's dialog offers Leave once it knows another owner stays (LV-1)
    // the owner's dialog is replaced once the owners are known (1856-1): look again on the screen
    const leaveButton = await screen.findByRole("button", { name: "Leave club" }, { timeout: 3000 });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(leaveButton);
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
      "Couldn't leave Chess Club. You're its only owner: invite a co-owner or transfer ownership in Settings › Ownership first.", expect.anything()));
    expect(toast.dismiss).toHaveBeenCalledWith("left-toast");                // LV-1: "You left" never stands beside the refusal
  });

  it("while an owner's co-owners load, asks nothing it can't know: a neutral title and Stay only (1856-1)", async () => {
    summary = "pending";
    backend({ ...member, owner: true });
    renderButton({ ...open, slug: "chess-club" }, "/c/chess-club", "*");
    fireEvent.click(await screen.findByRole("button", { name: /Member/ }, { timeout: 3000 }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Leave club/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading").textContent).toBe("Leave Chess Club?");
    expect(within(dialog).getByText("Checking the club's owners.")).toBeTruthy();
    expect(dialog.textContent).not.toContain("only owner");
    expect(within(dialog).getAllByRole("button").map((b) => b.textContent).filter((t) => t !== "Close")).toEqual(["Stay"]);
  });

  it("says when the owners can't be checked, with Try again, and never Leave on a guess (1856-2)", async () => {
    summary = "fails";
    backend({ ...member, owner: true });
    renderButton({ ...open, slug: "chess-club" }, "/c/chess-club", "*");
    fireEvent.click(await screen.findByRole("button", { name: /Member/ }, { timeout: 3000 }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Leave club/ }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.textContent).toContain("Couldn't check Chess Club's owners."));
    expect(within(dialog).queryByRole("button", { name: "Leave club" })).toBeNull();
    summary = { memberCount: 2, owners: [{ id: "u1", login: "student" }, ana] };   // the next try reads them
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(await within(dialog).findByRole("button", { name: "Leave club" }, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByRole("dialog")).toBe(dialog);                          // #1856: the same dialog, never a new one
    expect(screen.getByRole("dialog").textContent).toContain("Ana stays as owner.");
  });

  it("never offers the only owner Leave: Go to Ownership or Stay, saying why (LV-1, #1856)", async () => {
    const openOnly = async () => {
      fireEvent.click(await screen.findByRole("button", { name: /Member/ }, { timeout: 3000 }));
      fireEvent.click(await screen.findByRole("menuitem", { name: /Leave club/ }));
      await screen.findByRole("dialog");
      // the dialog that knows the owners replaces the neutral one (1856-1)
      await waitFor(() => expect(screen.queryByText("Checking the club's owners.")).toBeNull(), { timeout: 3000 });
      return screen.getByRole("dialog");
    };
    summary = { memberCount: 4, owners: [{ id: "u1", login: "student" }] };   // others in it, no other owner
    backend({ ...member, owner: true });
    renderButton({ ...open, slug: "chess-club" }, "/c/chess-club", "*");
    let dialog = await openOnly();
    expect(await within(dialog).findByText("A club always has an owner. Invite a co-owner in Settings › Ownership, then you can leave.")).toBeTruthy();
    expect(within(dialog).getByRole("heading").textContent).toBe("You're the only owner of Chess Club");
    expect(within(dialog).queryByRole("button", { name: "Leave club" })).toBeNull();
    expect(within(dialog).queryByText(/RSVP|progress|You keep your messages/)).toBeNull();     // no "what you lose"
    fireEvent.click(within(dialog).getByRole("button", { name: "Go to Ownership" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/c/chess-club/settings/ownership"));
    expect(api.DELETE).not.toHaveBeenCalled();
    cleanup();

    summary = { memberCount: 1, owners: [{ id: "u1", login: "student" }] };   // nobody else at all
    backend({ ...member, owner: true });
    renderButton({ ...open, slug: "chess-club" }, "/c/chess-club", "*");
    dialog = await openOnly();
    await waitFor(() => expect(dialog.textContent).toContain("Nobody else is in Chess Club yet. Invite someone as owner in Settings › Ownership, then you can leave."));
    expect(within(dialog).getByRole("button", { name: "Stay" })).toBeTruthy();
    expect(api.DELETE).not.toHaveBeenCalled();
  });

  it("offers Try again when a held leave fails otherwise (LD-3)", async () => {
    backend(member, visitor);
    vi.mocked(api.DELETE).mockRejectedValueOnce(new Error("offline")).mockResolvedValue({} as never);
    renderButton(open);
    await confirmLeave();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    vi.useRealTimers();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't leave Chess Club. Try again.", expect.objectContaining({ action: expect.objectContaining({ label: "Try again" }) })));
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

  it("joins by itself when our own Join button sent them to ?intent=join, once", async () => {
    backend(visitor, member);
    vi.mocked(api.POST).mockResolvedValue({ data: { status: "JOINED" } } as never);
    rememberJoinIntent("/c/chess-club");                                                // "Log in to join", before the 42 login
    renderButton(open, "/c/chess-club?intent=join");

    await waitFor(() => expect(api.POST).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/c/chess-club"));
    expect(await screen.findByRole("button", { name: /Member/ })).toBeTruthy();
    expect(api.POST).toHaveBeenCalledTimes(1);
  });

  it("asks first when ?intent=join came from anywhere else; Join joins (#1565, GA-8)", async () => {
    backend(visitor, member);
    vi.mocked(api.POST).mockResolvedValue({ data: { status: "JOINED" } } as never);
    renderButton(open, "/c/chess-club?intent=join");
    const dialog = await screen.findByRole("dialog", {}, { timeout: 3000 });
    expect(within(dialog).getByRole("heading", { name: "Join Chess Club?" })).toBeTruthy();
    expect(within(dialog).getByText("You'll see its chat, posts and events, and its members will see you.")).toBeTruthy();
    expect(api.POST).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/c/chess-club"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Join" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Joined Chess Club."));
  });

  it("Not now leaves the club page as it was, without joining (#1565)", async () => {
    backend(visitor);
    renderButton(open, "/c/chess-club?intent=join");
    fireEvent.click(within(await screen.findByRole("dialog", {}, { timeout: 3000 })).getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByTestId("location").textContent).toBe("/c/chess-club");
    expect(api.POST).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Join club" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Join club" })));   // SG-5
  });

  it("Escape on the ask it opened by itself puts focus on Join, not the page (SG-5)", async () => {
    backend(visitor);
    renderButton(open, "/c/chess-club?intent=join");
    fireEvent.keyDown(await screen.findByRole("dialog", {}, { timeout: 3000 }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Join club" })));
  });

  it("sends nothing to a club that approves from someone else's join link; its Ask to join stays (#1565)", async () => {
    backend(visitor);
    renderButton({ ...open, joinPolicy: "APPROVAL" }, "/c/chess-club?intent=join");
    expect(await screen.findByRole("button", { name: "Ask to join" }, { timeout: 3000 })).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/c/chess-club"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.POST).not.toHaveBeenCalled();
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

  it("says what leaving removes, with live counts, and what stays (#985)", async () => {
    const event = (title: string) => ({ eventId: title, title, startsAt: "2026-12-20T18:00:00Z", status: "GOING" });
    async function openDialog() {
      renderButton(open);
      fireEvent.click(await screen.findByRole("button", { name: /Member/ }, { timeout: 3000 }));
      fireEvent.click(await screen.findByRole("menuitem", { name: /Leave club/ }));
      await screen.findByRole("dialog");
      await waitFor(() => expect(screen.queryByText("Checking the club's owners.")).toBeNull(), { timeout: 3000 });
      return screen.getByRole("dialog");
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
    expect(within(dialog).getByText("Your progress on Run 5k is removed. Badges you earned stay.")).toBeTruthy();
    cleanup();

    leaving = {
      rsvps: { count: 5, first: [event("A"), event("B"), event("C")] },
      goals: { count: 2, first: [{ goalId: "g1", title: "Run 5k" }, { goalId: "g2", title: "Read 3 books" }] },
    };
    backend({ ...member, owner: true });
    dialog = await openDialog();
    expect(await within(dialog).findByText("Your 5 upcoming RSVPs are removed (the hosts see you're not going): A, B, C and 2 more.")).toBeTruthy();
    expect(within(dialog).getByText("Your progress on 2 goals is removed. Badges you earned stay.")).toBeTruthy();
    expect(within(dialog).getByText("You'll stop being an owner. Ana stays as owner.")).toBeTruthy();   // a co-owner: may leave
  });

  it("counts every answer to others' events, a 4th past the first three too, and never one to an event I host (LM-3, #1549)", async () => {
    const event = (title: string) => ({ eventId: title, title, startsAt: "2026-12-20T18:00:00Z", status: "GOING", hosting: false });
    const own = { eventId: "own", title: "Own night", startsAt: "2026-12-21T18:00:00Z" };
    const leaveLines = async () => {
      renderButton(open);
      fireEvent.click(await screen.findByRole("button", { name: /Member/ }, { timeout: 3000 }));
      fireEvent.click(await screen.findByRole("menuitem", { name: /Leave club/ }));
      const dialog = await screen.findByRole("dialog");
      await waitFor(() => expect(within(dialog).queryByLabelText("Checking what leaving removes")).toBeNull(), { timeout: 3000 });
      return dialog;
    };
    // the server as #892 answers: 4 answers to others' events, the first 3 listed, plus one to an event I host, apart
    leaving = { rsvps: { count: 4, first: [event("A"), event("B"), event("C")], hosted: [own], hostedCount: 1 }, goals: none };
    backend(member);
    let dialog = await leaveLines();
    expect(within(dialog).getByText("Your 4 upcoming RSVPs are removed (the hosts see you're not going): A, B, C and 1 more.")).toBeTruthy();
    expect(within(dialog).getByText(/^You host/).textContent).toContain("Own night");
    cleanup();
    // only an answer to my own event: no RSVP line at all
    leaving = { rsvps: { count: 0, first: [], hosted: [own], hostedCount: 1 }, goals: none };
    backend(member);
    dialog = await leaveLines();
    expect(within(dialog).getByText(/^You host/)).toBeTruthy();
    expect(within(dialog).queryByText(/RSVP/)).toBeNull();
  });

  it("says only what's true when the leave summary fails to load (LM-1, #1549)", async () => {
    backend(member);
    const answer = vi.mocked(api.GET).getMockImplementation() as unknown as (path: string, init: unknown) => Promise<unknown>;
    vi.mocked(api.GET).mockImplementation(((path: string, init: unknown) => path === "/api/clubs/{clubId}/my-upcoming-rsvps"
      ? Promise.reject(new ApiError(500, { status: 500 } as never)) : answer(path, init)) as never);
    renderButton(open);
    fireEvent.click(await screen.findByRole("button", { name: /Member/ }, { timeout: 3000 }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Leave club/ }));
    const dialog = await screen.findByRole("dialog");
    // #1838: goal progress is removed too, counted or not
    expect(await within(dialog).findByText("Your upcoming RSVPs and goal progress are removed. Your messages, posts and badges stay.")).toBeTruthy();
    expect(within(dialog).queryByText(/kept for 30 days|You host|passes to/)).toBeNull();   // no counted claims
  });

  it("back from Log in, asks before sending a request to a club that approves (CD-1, #1517)", async () => {
    backend(visitor, { ...visitor, pendingRequest: true });
    vi.mocked(api.POST).mockResolvedValue({ data: { status: "PENDING" } } as never);
    rememberJoinIntent("/c/chess-club");                                                 // "Log in to ask to join"
    renderButton({ ...open, joinPolicy: "APPROVAL" }, "/c/chess-club?intent=join");
    expect(await screen.findByRole("heading", { name: "Ask to join Chess Club?" })).toBeTruthy();
    expect(api.POST).not.toHaveBeenCalled();                                              // nothing sent unseen
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Ask to join" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledTimes(1));
    // FD-2 (#1833): Ask to join became Request sent; focus goes there, never to the page
    const sent = await screen.findByRole("button", { name: /Request sent/ }, { timeout: 3000 });
    await waitFor(() => expect(document.activeElement).toBe(sent), { timeout: 3000 });
  });

  it("logged out, says Log in to join or Log in to ask to join, and nothing for a hidden club (CD-1, #1517)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/me" ? null : undefined })) as never);
    renderButton({ ...open, joinPolicy: "APPROVAL" });
    expect(await screen.findByRole("link", { name: "Log in to ask to join" })).toBeTruthy();
    cleanup();
    renderButton(open);
    expect(await screen.findByRole("link", { name: "Log in to join" })).toBeTruthy();
    cleanup();
    renderButton({ ...open, hidden: true });
    await new Promise((done) => setTimeout(done, 30));
    expect(screen.queryByRole("link", { name: /Log in/ })).toBeNull();
  });
});
