import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDateClock } from "@/shared/lib/dates";
import { api } from "@/shared/api/client";
import { TestRouter } from "@/shared/navigation/testing";
import { RulesPage } from "./RulesPage";

beforeEach(() => setDateClock(() => new Date("2026-12-14T12:00:00Z")));   // PT-28: "this year" is 2026 here
afterEach(() => setDateClock(null));

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

const BODY = "Clubroom is for everyone.\n\n## 1. Be respectful\n\nWrite to marvin@42lisboa.com.\n\n## When something's wrong\n\nReport it.";

function renderPage() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter><RulesPage /></TestRouter></QueryClientProvider>);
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

  it("says what changed when the admin wrote it", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { version: 2, body: BODY, note: "Emoji count too.", publishedAt: "2026-12-20T12:00:00Z" } } as never);
    renderPage();
    expect((await screen.findByText("What changed:")).parentElement!.textContent).toBe("What changed: Emoji count too.");
    expect(screen.getByText("Last updated: Sun 20 Dec")).toBeTruthy();
  });
});
