import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDateClock } from "@/shared/lib/dates";
import { api } from "@/shared/api/client";
import { TestRouter } from "@/shared/navigation/testing";
import { RulesPage } from "./RulesPage";

beforeEach(() => setDateClock(() => new Date("2026-12-14T12:00:00Z")));   // PT-28: "this year" is 2026 here
afterEach(() => setDateClock(null));

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

const BODY = "Clubroom is for everyone.\n\n## 1. Be respectful\n\nWrite to marvin@42lisboa.com.\n\n## When something's wrong\n\nReport it.";

function renderPage(url?: string) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter url={url}><RulesPage /></TestRouter></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("community rules (E42-S09, E42-S10)", () => {
  it("shows the newest version under the page title, with when it last changed", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { version: 1, body: BODY, note: null, publishedAt: "2026-12-07T12:00:00Z" } } as never);
    renderPage();
    // the Markdown renderer loads on demand (E21-S02): under a loaded test run that takes past findBy's 1 s default
    expect(await screen.findByRole("heading", { level: 2, name: "1. Be respectful" }, { timeout: 5000 })).toBeTruthy();
    expect(api.GET).toHaveBeenCalledWith("/api/public/community-rules");
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual(["Community rules"]);
    expect(screen.getByText("Last updated: Mon 7 Dec")).toBeTruthy();
    expect(screen.queryByText(/^What changed/)).toBeNull();
    expect(screen.getByRole("link", { name: "marvin@42lisboa.com" }).getAttribute("href")).toBe("mailto:marvin@42lisboa.com");
  });

  it("for 14 days after a change, says what changed in its own card on top (#1834)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { version: 2, body: BODY, note: "Emoji count too.", publishedAt: "2026-12-10T12:00:00Z" } } as never);
    renderPage();
    const heading = await screen.findByRole("heading", { level: 2, name: "What changed" });
    const card = heading.closest("section")!;
    expect(card.textContent).toBe("What changedThe Community rules changed on Thu 10 Dec.Emoji count too.");
    expect(screen.getByText("Emoji count too.").getAttribute("dir")).toBe("auto");
    expect(screen.queryByText("What changed:")).toBeNull();                       // not twice
    expect(screen.getByText("Last updated: Thu 10 Dec")).toBeTruthy();
  });

  it("after 14 days, folds what changed back into the header's line (#1834)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { version: 2, body: BODY, note: "Emoji count too.", publishedAt: "2026-11-20T12:00:00Z" } } as never);
    renderPage();
    expect((await screen.findByText("What changed:")).parentElement!.textContent).toBe("What changed: Emoji count too.");
    expect(screen.queryByRole("heading", { name: "What changed" })).toBeNull();
  });

  it("lands on What changed from the notice's link, with focus there (#1834)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { version: 2, body: BODY, note: "Emoji count too.", publishedAt: "2026-12-10T12:00:00Z" } } as never);
    renderPage("/rules#what-changed");
    const heading = await screen.findByRole("heading", { level: 2, name: "What changed" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });
});
