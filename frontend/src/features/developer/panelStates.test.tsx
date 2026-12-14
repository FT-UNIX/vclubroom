import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { TestRouter } from "@/shared/navigation/testing";
import { CalendarFeedPanel } from "@/features/calendar/CalendarFeedPanel";
import { AppsPanel } from "./AppsPanel";
import { AuthorizedAppsPanel } from "./AuthorizedAppsPanel";
import { TokensPanel } from "./TokensPanel";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

function show(panel: ReactNode) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter>{panel}</TestRouter></QueryClientProvider>);
}

/** #1573: a failed load says so with Try again, and never shows the empty state or its action. */
describe("settings panels that failed to load", () => {
  it.each([
    ["the calendar link (LS-4)", <CalendarFeedPanel key="c" />, "Couldn't load your calendar link.", ["You have no calendar link yet."], /Get my calendar link|Get a new link/],
    ["tokens (LS-1)", <TokensPanel key="t" />, "Couldn't load your tokens.", ["No tokens yet."], /New token/],
    ["apps (LS-2)", <AppsPanel key="a" />, "Couldn't load your apps.", ["No apps yet."], /Register an app/],
    ["allowed apps (LS-3)", <AuthorizedAppsPanel key="z" />, "Couldn't load the apps you allowed.", ["No apps can use your account."], null],
  ] as const)("%s", async (_name, panel, failed, empties, action) => {
    vi.mocked(api.GET).mockRejectedValue(new Error("down"));
    show(panel);
    expect(await screen.findByText(failed, {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    for (const empty of empties) expect(screen.queryByText(empty)).toBeNull();
    if (action) expect(screen.queryByRole("button", { name: action })).toBeNull();
  });

  it("offers Get my calendar link only once a loaded answer says there's none (LS-4)", async () => {
    let answer!: (value: unknown) => void;
    vi.mocked(api.GET).mockReturnValue(new Promise((resolve) => { answer = resolve; }) as never);
    show(<CalendarFeedPanel />);
    expect(screen.queryByRole("button", { name: /Get my calendar link/ })).toBeNull();               // still loading
    answer({ data: {} });
    expect(await screen.findByText("You have no calendar link yet.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Get my calendar link/ })).toBeTruthy();
  });
});
