import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter, type TestRouterHandle } from "@/shared/navigation/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ClubDirectoryPage } from "./ClubDirectoryPage";

let router: TestRouterHandle;

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

const chess = { clubId: "c1", slug: "chess", name: "Chess Club", category: "Games", status: "ACTIVE", memberCount: 3 };
const oldies = { clubId: "c2", slug: "oldies", name: "Old Radio", category: "Music", status: "ARCHIVED", memberCount: 1 };

/** Categories, and a directory page whose content depends on the query, like the backend. */
function backend(totalElements = 1) {
  vi.mocked(api.GET).mockImplementation(((path: string, init?: { params: { query: Record<string, unknown> } }) => {
    if (path === "/api/public/categories") return Promise.resolve({ data: ["Tech", "Games", "Music"] });
    if (path === "/api/me") return Promise.resolve({ data: { id: "u1", login: "ana" } });
    const query = init?.params.query ?? {};
    const items = totalElements === 0 ? [] : query.status === "ALL" ? [chess, oldies] : [chess];
    return Promise.resolve({ data: { items, page: query.page, size: 12, totalElements: totalElements === 0 ? 0 : Math.max(totalElements, items.length) } });
  }) as never);
}

/** The last query the page sent to /api/public/clubs. */
type Call = [string, { params?: { query?: Record<string, unknown> } }?];
const lastQuery = () => (vi.mocked(api.GET).mock.calls as unknown as Call[])
  .filter(([path]) => path === "/api/public/clubs").at(-1)?.[1]?.params?.query;

function renderDirectory(url = "/clubs") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TestRouter url={url} path="/clubs" onReady={(handle) => { router = handle; }}><ClubDirectoryPage /></TestRouter>
    </QueryClientProvider>,
  );
  return router;
}

beforeEach(() => {
  window.scrollTo = vi.fn() as never;     // jsdom has no scrolling
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ClubDirectoryPage", () => {
  it("says the count in one status region that stays there, \"0 clubs\" too (D6, #1517)", async () => {
    backend(0);
    renderDirectory("/clubs?q=nothing");
    await waitFor(() => expect(screen.getAllByRole("status").some((region) => region.textContent === "0 clubs")).toBe(true));
  });

  it("offers members \"Start a club\" (E47-S04)", async () => {
    backend();
    renderDirectory();
    expect((await screen.findByRole("link", { name: "Start a club" })).getAttribute("href")).toBe("/clubs/new");
  });

  it("says the clubs couldn't load, with Retry, instead of \"no clubs\" (E57-S02)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => path === "/api/public/clubs"
      ? Promise.reject(new Error("offline")) : Promise.resolve({ data: path === "/api/public/categories" ? [] : null })) as never);
    renderDirectory();
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't load the clubs");
    backend();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Chess Club")).toBeTruthy();
  });

  it("reads its filters from the URL", async () => {
    backend();
    renderDirectory("/clubs?category=Games&sort=new&tag=chess");

    expect(await screen.findByRole("link", { name: /^Chess Club/ })).toBeTruthy();
    expect(lastQuery()).toMatchObject({ category: "Games", sort: "new", tag: "chess", status: "ACTIVE", page: 0, size: 12 });
    expect((await screen.findByRole("button", { name: "Games" })).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("tab", { name: "Newest" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "Remove filter: #chess" })).toBeTruthy();
  });

  it("searches once the user pauses typing", async () => {
    backend();
    const router = renderDirectory();

    fireEvent.change(await screen.findByRole("searchbox", { name: "Search clubs" }), { target: { value: "chess" } });
    await waitFor(() => expect(router.location().search).toBe("?q=chess"));
    await waitFor(() => expect(lastQuery()).toMatchObject({ q: "chess" }));
  });

  it("filters by category and includes archived clubs on request", async () => {
    backend();
    const router = renderDirectory();

    fireEvent.click(await screen.findByRole("button", { name: "Music" }));
    await waitFor(() => expect(router.location().search).toBe("?category=Music"));
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() => expect(router.location().search).toBe("?category=Music&status=ALL"));
    expect(await screen.findByText("Archived")).toBeTruthy();
  });

  it("pages through many results", async () => {
    backend(30);
    const router = renderDirectory();

    expect(await screen.findByText("Page 1 of 3")).toBeTruthy();
    const next = screen.getByRole("link", { name: "Next" });           // a link: it works without JavaScript (NX-4)
    expect(next.getAttribute("href")).toBe("/clubs?page=1");
    fireEvent.click(next);
    await waitFor(() => expect(router.location().search).toBe("?page=1"));
    await waitFor(() => expect(lastQuery()).toMatchObject({ page: 1 }));
    expect(await screen.findByText("Page 2 of 3")).toBeTruthy();
  });

  it("offers to clear filters when nothing matches", async () => {
    backend(0);
    const router = renderDirectory("/clubs?category=Tech&q=zzz");

    fireEvent.click(await screen.findByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(router.location().search).toBe(""));
    expect((screen.getByRole("searchbox", { name: "Search clubs" }) as HTMLInputElement).value).toBe("");
  });
});
