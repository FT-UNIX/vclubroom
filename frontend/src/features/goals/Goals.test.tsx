import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { toast } from "sonner";
import { ClubGoalsPage } from "./ClubGoalsPage";
import { FeaturedGoalStrip } from "./FeaturedGoalStrip";
import { GoalPage } from "./GoalPage";
import { membershipKeys } from "@/features/membership";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() } }));
const toastSuccess = vi.fn();
const toastPlain = vi.fn();
const toastDismiss = vi.fn();
vi.mock("sonner", () => ({ toast: Object.assign((...a: unknown[]) => toastPlain(...a),
  { success: (...a: unknown[]) => toastSuccess(...a), error: vi.fn(), dismiss: (...a: unknown[]) => toastDismiss(...a) }) }));

const ana = { id: "u1", login: "ana", displayName: "Ana" };
const dune = { id: "g1", clubId: "c1", title: "Read Dune", kind: "MILESTONES", progress: "PERSONAL", featured: true, archived: false,
  ended: false, itemCount: 3, myDone: 1, joiners: 4, joined: true, canManage: true,
  items: [
    { id: "i1", title: "Chapters 1-5", dueOn: "2026-12-10", position: 0, doneByMe: true, doneCount: 3, finishers: [ana] },
    { id: "i2", title: "Chapters 6-10", dueOn: "2026-12-20", position: 1, doneByMe: false, doneCount: 0, finishers: [] },
    { id: "i3", title: "The end", position: 2, doneByMe: false, doneCount: 0, finishers: [] },
  ] };

function inClub(path: string, route: string, element: React.ReactNode) {
  render(<QueryClientProvider client={new QueryClient()}>
    <TestRouter url={path} path={route} outletContext={{ id: "c1", slug: "chess", status: "ACTIVE" }}>{element}</TestRouter>
  </QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Club goals (E36-S01)", () => {
  it("lists goals with a text equivalent of the segmented bar", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/clubs/{clubId}/membership/me"
      ? { member: true, owner: false, permissions: ["GOALS_MANAGE"] } : [dune] })) as never);   // GO-1: the club says who starts goals
    inClub("/c/chess/goals", "/c/:slug/goals", <ClubGoalsPage />);
    const list = await screen.findByRole("list", { name: "Goals" });
    expect(within(list).getByRole("link", { name: /Read Dune/ }).getAttribute("href")).toBe("/c/chess/goals/g1");
    expect(within(list).getByText("You: 1 of 3")).toBeTruthy();
    expect(within(list).getByText("4 joined")).toBeTruthy();
    expect(screen.getByRole("button", { name: "New goal" })).toBeTruthy();
  });

  it("offers New goal only to who may start one, with no goals yet too, and says what's next (GO-1, #1677)", async () => {
    const as = (permissions: string[]) => vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data:
      path === "/api/clubs/{clubId}/membership/me" ? { member: true, owner: false, permissions } : [] })) as never);
    as([]);
    inClub("/c/chess/goals", "/c/:slug/goals", <ClubGoalsPage />);
    expect(await screen.findByText("When the club starts one, it shows here.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New goal" })).toBeNull();
    cleanup();
    as(["GOALS_MANAGE"]);
    inClub("/c/chess/goals", "/c/:slug/goals", <ClubGoalsPage />);
    expect(await screen.findByText("Set one the club can work on together.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "New goal" })).toBeTruthy();
  });

  it("says why a shared goal I haven't joined won't tick (GM-1, #1459)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { ...dune, progress: "SHARED", joined: false, canManage: false } } as never);
    inClub("/c/chess/goals/g1", "/c/:slug/goals/:goalId", <GoalPage />);
    expect(await screen.findByText("Join this goal to tick its items.")).toBeTruthy();
  });

  it("says an ended goal has ended (failure-copy.md:56), and reads it again (GM-3, #1459)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: dune } as never);
    vi.mocked(api.PUT).mockRejectedValue(new ApiError(422, { status: 422, code: "GOAL_ENDED" } as never));
    inClub("/c/chess/goals/g1", "/c/:slug/goals/:goalId", <GoalPage />);
    fireEvent.click(await screen.findByRole("button", { name: 'Mark "Chapters 6-10" done' }));
    await waitFor(() => expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe("This goal has ended."));
  });

  it("asks someone no longer in the club to join it on a goal's page too, with focus on the line (M-1, #1829)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => path.includes("goals")
      ? Promise.reject(new ApiError(403, { status: 403, code: "GOALS_MEMBERS_ONLY" } as never))
      : Promise.resolve(path.includes("membership") ? { data: { member: false } } : { data: { id: "u1", login: "ana" } })) as never);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(membershipKeys.me("c1"), { member: true });              // what the page held: still a member
    const invalidated = vi.spyOn(client, "invalidateQueries");
    render(<QueryClientProvider client={client}>
      <TestRouter url="/c/chess/goals/g1" path="/c/:slug/goals/:goalId"
                  outletContext={{ id: "c1", slug: "chess", name: "Chess Club", status: "ACTIVE", joinPolicy: "OPEN" }}><GoalPage /></TestRouter>
    </QueryClientProvider>);
    const line = await screen.findByRole("heading", { name: "Join Chess Club to see its goals." });
    expect(screen.queryByText("This goal isn't available.")).toBeNull();
    expect(await screen.findByRole("button", { name: "Join club" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(line));
    // the club's header still said Member: the club and the membership are read again
    const keys = invalidated.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey));
    expect(keys).toContain(JSON.stringify(membershipKeys.me("c1")));
    expect(keys).toContain(JSON.stringify(["club", "chess"]));
    expect(keys).toContain(JSON.stringify(membershipKeys.summary("c1")));     // M-1c (#1854): "3 members" too
  });

  it("a goal that failed keeps its failure on screen while it's asked again, never the skeleton (M-1b, #1854)", async () => {
    let again: (value: unknown) => void = () => {};
    let calls = 0;
    vi.mocked(api.GET).mockImplementation(((path: string) => {
      if (!path.includes("goals")) return Promise.resolve({ data: { id: "u1", login: "ana" } });
      calls += 1;
      return calls === 1 ? Promise.reject(new ApiError(500, { status: 500 } as never)) : new Promise((done) => { again = done; });
    }) as never);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(<QueryClientProvider client={client}>
      <TestRouter url="/c/chess/goals/g1" path="/c/:slug/goals/:goalId"
                  outletContext={{ id: "c1", slug: "chess", name: "Chess Club", status: "ACTIVE", joinPolicy: "OPEN" }}><GoalPage /></TestRouter>
    </QueryClientProvider>);
    expect(await screen.findByText(/Couldn't load this goal/)).toBeTruthy();
    act(() => { void client.invalidateQueries(); });                          // the live connection's connect, say
    await waitFor(() => expect(calls).toBe(2));
    expect(screen.getByText(/Couldn't load this goal/)).toBeTruthy();         // still there while it's asked again
    expect(container.querySelector("[data-slot=skeleton]")).toBeNull();
    await act(async () => { again({ data: { id: "g1", clubId: "c1", title: "Read 3 books", kind: "CHECKLIST", items: [], archived: false, ended: false } }); });
    expect(await screen.findByText("Read 3 books")).toBeTruthy();
    expect(screen.queryByText(/Couldn't load this goal/)).toBeNull();
  });

  it("on a fresh visit from outside the club, reads nothing again, so the page doesn't restart (M-1b, #1852)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => path.includes("goals")
      ? Promise.reject(new ApiError(403, { status: 403, code: "GOALS_MEMBERS_ONLY" } as never))
      : Promise.resolve(path.includes("membership") ? { data: { member: false } } : { data: { id: "u1", login: "ana" } })) as never);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidated = vi.spyOn(client, "invalidateQueries");
    render(<QueryClientProvider client={client}>
      <TestRouter url="/c/chess/goals/g1" path="/c/:slug/goals/:goalId"
                  outletContext={{ id: "c1", slug: "chess", name: "Chess Club", status: "ACTIVE", joinPolicy: "OPEN" }}><GoalPage /></TestRouter>
    </QueryClientProvider>);
    const line = await screen.findByRole("heading", { name: "Join Chess Club to see its goals." });
    await waitFor(() => expect(document.activeElement).toBe(line));
    expect(invalidated).not.toHaveBeenCalled();
  });

  it("puts focus on This goal has ended. when a check-in finds it ended (EG-3, #1829)", async () => {
    const kata = { id: "g2", clubId: "c1", title: "Daily kata", kind: "CHALLENGE", cadence: "DAILY", progress: "PERSONAL", archived: false,
      ended: false, joiners: 3, joined: true, canManage: false, challenge: { checkedIn: false, currentStreak: 2, longestStreak: 4, checkedInCount: 1, recent: [] } };
    let current: object = kata;
    vi.mocked(api.GET).mockImplementation((() => Promise.resolve({ data: current })) as never);
    vi.mocked(api.PUT).mockImplementation((() => {
      current = { ...kata, ended: true, archived: true };                       // it ended meanwhile
      return Promise.reject(new ApiError(422, { status: 422, code: "GOAL_ENDED" } as never));
    }) as never);
    inClub("/c/chess/goals/g2", "/c/:slug/goals/:goalId", <GoalPage />);
    const checkIn = await screen.findByRole("button", { name: /^Check in/ });
    checkIn.focus();
    fireEvent.click(checkIn);
    const line = await screen.findByText("This goal has ended.");
    await waitFor(() => expect(document.activeElement).toBe(line));
  });

  it("asks someone no longer in the club to join it (GM-3, GOALS_MEMBERS_ONLY)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: dune } as never);
    vi.mocked(api.PUT).mockRejectedValue(new ApiError(403, { status: 403, code: "GOALS_MEMBERS_ONLY" } as never));
    render(<QueryClientProvider client={new QueryClient()}>
      <TestRouter url="/c/chess/goals/g1" path="/c/:slug/goals/:goalId" outletContext={{ id: "c1", slug: "chess", name: "Chess Club", status: "ACTIVE" }}><GoalPage /></TestRouter>
    </QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: 'Mark "Chapters 6-10" done' }));
    await waitFor(() => expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe("Join Chess Club to see its goals."));
  });

  it("asks someone outside the club to join it to see its goals, with Join club (failure-copy.md:213)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => path.includes("goals")       // the client throws a refusal
      ? Promise.reject(new ApiError(403, { status: 403, code: "GOALS_MEMBERS_ONLY" } as never))
      : Promise.resolve(path.includes("membership") ? { data: { member: false } } : { data: { id: "u1", login: "ana" } })) as never);
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TestRouter url="/c/chess/goals" path="/c/:slug/goals"
                  outletContext={{ id: "c1", slug: "chess", name: "Chess Club", status: "ACTIVE", joinPolicy: "OPEN" }}><ClubGoalsPage /></TestRouter>
    </QueryClientProvider>);
    expect(await screen.findByText("Join Chess Club to see its goals.")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Join club" })).toBeTruthy();
    expect(screen.queryByText(/Couldn't load/)).toBeNull();
  });

  it("waits for the membership before saying whose empty line it is (#1459 review)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => path.includes("membership")
      ? new Promise(() => {}) : Promise.resolve({ data: [] })) as never);
    render(<QueryClientProvider client={new QueryClient()}>
      <TestRouter url="/c/chess/goals" path="/c/:slug/goals" outletContext={{ id: "c1", slug: "chess", status: "ACTIVE" }}><ClubGoalsPage /></TestRouter>
    </QueryClientProvider>);
    await waitFor(() => expect(vi.mocked(api.GET).mock.calls.some((call) => String((call as unknown[])[0]).includes("goals"))).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText("When the club starts one, it shows here.")).toBeNull();
    expect(screen.queryByText("Set one the club can work on together.")).toBeNull();
  });

  it("says the goals couldn't load, with Try again, never the error's own text (RE-2, #1586)", async () => {
    let failing = true;
    vi.mocked(api.GET).mockImplementation((() => Promise.resolve(failing
      ? { error: { status: 500, detail: "java.lang.NullPointerException" } } : { data: [dune] })) as never);
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TestRouter url="/c/chess/goals" path="/c/:slug/goals" outletContext={{ id: "c1", slug: "chess", status: "ACTIVE" }}><ClubGoalsPage /></TestRouter>
    </QueryClientProvider>);
    expect(await screen.findByText(/Couldn't load the goals/)).toBeTruthy();
    expect(screen.queryByText(/NullPointer/)).toBeNull();
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(await screen.findByRole("list", { name: "Goals" })).toBeTruthy();
  });

  it("offers Announce my finishes on my own goal from the start, on a shared one only once joined (CG-6, #1750)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { ...dune, announceFinish: true, joined: false } } as never);
    inClub("/c/chess/goals/g1", "/c/:slug/goals/:goalId", <GoalPage />);
    expect(await screen.findByRole("switch", { name: /Announce my finishes/ })).toBeTruthy();       // personal: joins quietly
    cleanup();
    vi.mocked(api.GET).mockResolvedValue({ data: { ...dune, progress: "SHARED", announceFinish: true, joined: false } } as never);
    inClub("/c/chess/goals/g1", "/c/:slug/goals/:goalId", <GoalPage />);
    await screen.findByText("Read Dune");
    expect(screen.queryByRole("switch", { name: /Announce my finishes/ })).toBeNull();
    cleanup();
    vi.mocked(api.GET).mockResolvedValue({ data: { ...dune, progress: "SHARED", announceFinish: true, joined: true } } as never);
    inClub("/c/chess/goals/g1", "/c/:slug/goals/:goalId", <GoalPage />);
    expect(await screen.findByRole("switch", { name: /Announce my finishes/ })).toBeTruthy();
  });

  it("ticks an item with Undo, shows only finishers, and leaves", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: dune } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: dune } as never);
    vi.mocked(api.DELETE).mockResolvedValue({ data: dune } as never);
    inClub("/c/chess/goals/g1", "/c/:slug/goals/:goalId", <GoalPage />);

    fireEvent.click(await screen.findByRole("button", { name: 'Mark "Chapters 6-10" done' }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/goal-items/{itemId}/done", { params: { path: { itemId: "i2" } } }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Done: Chapters 6-10", expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) })));

    fireEvent.click(screen.getByRole("button", { name: "Everyone" }));
    const items = screen.getByRole("list", { name: "Items" });
    expect(within(items).getByLabelText("Finished by Ana and 2 more")).toBeTruthy();
    expect(within(items).getByText("3 of 4")).toBeTruthy();

    // R2CG-29 (#1097): Leave goes at once with 10 s of Undo; the call waits for the toast to go
    fireEvent.click(screen.getByRole("button", { name: "Leave goal" }));
    expect(toastPlain).toHaveBeenCalledWith("You left Read Dune.", expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) }));
    expect(screen.getByRole("button", { name: "Join this goal" })).toBeTruthy();
    expect(api.DELETE).not.toHaveBeenCalled();
    const left = toastPlain.mock.calls.at(-1)![1] as { onAutoClose: () => void };
    left.onAutoClose();
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/goals/{goalId}/join", { params: { path: { goalId: "g1" } } }));
  });

  it("End goal asks first and has no Undo; Reopen goes at once with Undo (GL-1)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: dune } as never);
    vi.mocked(api.PATCH).mockResolvedValue({ data: dune } as never);
    inClub("/c/chess/goals/g1", "/c/:slug/goals/:goalId", <GoalPage />);
    fireEvent.click(await screen.findByRole("button", { name: "End goal" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("End Read Dune?")).toBeTruthy();
    // 1.5.0: no ended notice yet (#1391), so the confirm promises none
    expect(within(dialog).getByText("It moves to Ended. You can reopen it within 7 days.")).toBeTruthy();
    expect(dialog.textContent).not.toContain("told");
    expect(api.PATCH).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "End goal" }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Read Dune ended."));
    expect(api.PATCH).toHaveBeenCalledWith("/api/goals/{goalId}", { params: { path: { goalId: "g1" } }, body: { archived: true } });
    cleanup();

    vi.mocked(api.GET).mockResolvedValue({ data: { ...dune, archived: true, ended: true, reopenUntil: "2099-12-10" } } as never);
    inClub("/c/chess/goals/g1", "/c/:slug/goals/:goalId", <GoalPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Reopen goal" }));
    await waitFor(() => expect(api.PATCH).toHaveBeenLastCalledWith("/api/goals/{goalId}", { params: { path: { goalId: "g1" } }, body: { archived: false } }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Read Dune is open again.", expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) })));
    const reopened = toastSuccess.mock.calls.at(-1)![1] as { action: { onClick: (event: never) => void } };
    toastSuccess.mockClear();
    reopened.action.onClick({ preventDefault: vi.fn() } as never);                                          // Undo ends it again: told as ended, no Undo
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Read Dune ended."));
    expect(api.PATCH).toHaveBeenLastCalledWith("/api/goals/{goalId}", { params: { path: { goalId: "g1" } }, body: { archived: true } });
  });

  it("an old Reopen toast's Undo goes once End or Reopen is pressed again, and never races a change (GL-1 review)", async () => {
    vi.mocked(api.GET).mockResolvedValueOnce({ data: { ...dune, archived: true, ended: true, reopenUntil: "2099-12-10", endedBefore: true } } as never)
      .mockReturnValue(new Promise(() => {}) as never);                     // refetches never answer: the PATCHes decide
    const open = { ...dune, endedBefore: true }, closed = { ...open, archived: true, ended: true, reopenUntil: "2099-12-10" };
    vi.mocked(api.PATCH).mockResolvedValueOnce({ data: open } as never).mockResolvedValueOnce({ data: closed } as never)
      .mockReturnValueOnce(new Promise(() => {}) as never);                 // the second Reopen stays out
    toastSuccess.mockReturnValueOnce("reopened-1");
    inClub("/c/chess/goals/g1", "/c/:slug/goals/:goalId", <GoalPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Reopen goal" }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Read Dune is open again.", expect.anything()));
    const firstUndo = (toastSuccess.mock.calls.at(-1)![1] as { action: { onClick: (event: { preventDefault: () => void }) => void } }).action.onClick;
    fireEvent.click(await screen.findByRole("button", { name: "End goal" }));
    expect(toastDismiss).toHaveBeenCalledWith("reopened-1");               // its Undo is gone
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "End goal" }));
    fireEvent.click(await screen.findByRole("button", { name: "Reopen goal" }));
    await waitFor(() => expect(api.PATCH).toHaveBeenCalledTimes(3));
    const keepOpen = vi.fn();
    firstUndo({ preventDefault: keepOpen });                                // pressed anyway, while the Reopen is out
    expect(api.PATCH).toHaveBeenCalledTimes(3);
    expect(keepOpen).toHaveBeenCalled();                                    // its toast stays, for a later press
    expect(screen.getByRole("button", { name: "Reopening…" })).toBeTruthy();   // F460-2
  });

  it("says until when an ended goal can be reopened, then offers no Reopen, and a stale Reopen says why (GL-1)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { ...dune, archived: true, ended: true, reopenUntil: "2099-12-10" } } as never);
    inClub("/c/chess/goals/g1", "/c/:slug/goals/:goalId", <GoalPage />);
    expect(await screen.findByText("You can reopen it until 10 Dec 2099.")).toBeTruthy();
    vi.mocked(api.PATCH).mockRejectedValue(new ApiError(409, { status: 409, code: "GOAL_REOPEN_EXPIRED", detail: "Too late." }));
    fireEvent.click(screen.getByRole("button", { name: "Reopen goal" }));
    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledWith("Read Dune ended more than 7 days ago, so it can't be reopened.", expect.anything()));
    cleanup();

    vi.mocked(api.GET).mockResolvedValue({ data: { ...dune, archived: true, ended: true, reopenUntil: "2020-01-01" } } as never);
    inClub("/c/chess/goals/g1", "/c/:slug/goals/:goalId", <GoalPage />);
    expect(await screen.findByRole("button", { name: "Delete…" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reopen goal" })).toBeNull();
    expect(screen.queryByText(/You can reopen it/)).toBeNull();
    cleanup();

    vi.mocked(api.GET).mockResolvedValue({ data: { ...dune, archived: true, ended: true } } as never);   // F460-3: no date sent
    inClub("/c/chess/goals/g1", "/c/:slug/goals/:goalId", <GoalPage />);
    expect(await screen.findByRole("button", { name: "Reopen goal" })).toBeTruthy();
    expect(screen.queryByText(/You can reopen it/)).toBeNull();
  });

  it("ending a goal that ended before says nobody is told again (GL-1)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { ...dune, endedBefore: true } } as never);
    vi.mocked(api.PATCH).mockResolvedValue({ data: { ...dune, archived: true, ended: true, reopenUntil: "2099-12-10", endedBefore: true } } as never);
    inClub("/c/chess/goals/g1", "/c/:slug/goals/:goalId", <GoalPage />);
    fireEvent.click(await screen.findByRole("button", { name: "End goal" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("End Read Dune again?")).toBeTruthy();
    expect(within(dialog).getByText("Everyone who joined was told when it first ended, so nobody is told again.")).toBeTruthy();
    vi.mocked(api.GET).mockReturnValue(new Promise(() => {}) as never);                // the refetch never answers
    fireEvent.click(within(dialog).getByRole("button", { name: "End goal" }));
    expect(await screen.findByRole("button", { name: "Reopen goal" })).toBeTruthy();   // from the PATCH's answer
  });

  it("the featured strip's I'm done ticks my next unfinished item", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: [dune] } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: dune } as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><FeaturedGoalStrip clubId="c1" slug="chess" /></TestRouter></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "I'm done: Chapters 6-10" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/goal-items/{itemId}/done", { params: { path: { itemId: "i2" } } }));
    expect(screen.getByText(/3 of 4 at/)).toBeTruthy();
  });

  it("shows nothing for non-members", async () => {
    vi.mocked(api.GET).mockResolvedValue({ error: { detail: "Only the club's members see its goals." } } as never);
    const { container } = render(<QueryClientProvider client={new QueryClient()}><TestRouter><FeaturedGoalStrip clubId="c1" slug="chess" /></TestRouter></QueryClientProvider>);
    await waitFor(() => expect(api.GET).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});
