import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useLocation } from "@/shared/navigation";
import { TestRouter } from "@/shared/navigation/testing";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { JoinButton, type JoinableClub } from "./JoinButton";
import { ApiError } from "@/shared/api/errors";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const open: JoinableClub = { id: "c1", name: "Chess Club", status: "ACTIVE", joinPolicy: "OPEN" };
const visitor = { member: false, owner: false, roles: [], permissions: [] };
const member = { ...visitor, member: true };

/** GET /api/me and my membership; each refetch of the membership returns the next answer in the list. */
function backend(...memberships: object[]) {
  const answers = [...memberships];
  vi.mocked(api.GET).mockImplementation(((path: string) => {
    if (path === "/api/me") return Promise.resolve({ data: { id: "u1", login: "student", admin: false } });
    if (path === "/api/clubs/{clubId}/membership/me") return Promise.resolve({ data: answers.length > 1 ? answers.shift() : answers[0] });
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
    fireEvent.click(Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Leave club")!);

    await waitFor(() => expect(vi.mocked(api.DELETE).mock.calls[0]?.[0]).toBe("/api/clubs/{clubId}/members/me"));
    expect(await screen.findByRole("button", { name: "Join club" })).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });     // no h1 here: said after the wait
    expect(toast.success).toHaveBeenCalledWith("You left Chess Club.");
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
    fireEvent.click(Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Leave club")!);
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/clubs"));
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
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("You left Chess Club."));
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
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("You left Chess Club."));
    expect(screen.queryByRole("button", { name: "Join club" })).toBeNull();      // archived: no way back in from here
  });

  it("explains why the last owner cannot leave", async () => {
    backend({ ...member, owner: true });
    vi.mocked(api.DELETE).mockRejectedValue(new ApiError(409, { status: 409, code: "LAST_OWNER", detail: "A club must keep at least one owner. Invite a co-owner first." }));
    renderButton(open);

    fireEvent.click(await screen.findByRole("button", { name: /Member/ }, { timeout: 3000 }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /Leave club/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Leave club")!);

    // in the dialog, not in a toast behind it (E57-S03)
    expect((await within(dialog).findByRole("alert")).textContent).toBe("A club always has an owner. Invite a co-owner in Settings › Ownership first.");
    expect(toast.error).not.toHaveBeenCalled();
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
});
