import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ClubGoalsPage } from "./ClubGoalsPage";
import { FeaturedGoalStrip } from "./FeaturedGoalStrip";
import { GoalPage } from "./GoalPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() } }));
const toastSuccess = vi.fn();
vi.mock("sonner", () => ({ toast: { success: (...a: unknown[]) => toastSuccess(...a), error: vi.fn() } }));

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
    vi.mocked(api.GET).mockResolvedValue({ data: [dune] } as never);
    inClub("/c/chess/goals", "/c/:slug/goals", <ClubGoalsPage />);
    const list = await screen.findByRole("list", { name: "Goals" });
    expect(within(list).getByRole("link", { name: /Read Dune/ }).getAttribute("href")).toBe("/c/chess/goals/g1");
    expect(within(list).getByText("You: 1 of 3")).toBeTruthy();
    expect(within(list).getByText("4 joined")).toBeTruthy();
    expect(screen.getByRole("button", { name: "New goal" })).toBeTruthy();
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

    fireEvent.click(screen.getByRole("button", { name: "Leave goal" }));
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/goals/{goalId}/join", { params: { path: { goalId: "g1" } } }));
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
