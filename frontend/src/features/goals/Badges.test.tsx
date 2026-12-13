import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { SystemRow } from "@/shared/ui/SystemRow";
import { BadgeList, BadgeSettings, describeBadge } from "./BadgeList";
import type { components } from "@/shared/api/schema";

type GoalBadge = components["schemas"]["GoalBadge"];

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function wrap(node: React.ReactNode) {
  render(<QueryClientProvider client={new QueryClient()}><TestRouter>{node}</TestRouter></QueryClientProvider>);
}

describe("Badges and system rows (E36-S03)", () => {
  it("lists badges with words next to the art, per club", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { badges: [
      { kind: "FINISHER", clubId: "c1", clubSlug: "chess", clubName: "Chess Club" },
      { kind: "EARLY_BIRD", clubId: "c1", clubSlug: "chess", clubName: "Chess Club" },
    ] } } as never);
    wrap(<BadgeList userId="u1" />);
    expect(await screen.findByText("Finished 5 goals in Chess Club")).toBeTruthy();
    expect(screen.getByText("Early bird")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Chess Club" })).toHaveLength(2);
  });

  it("names no club, links nowhere and shows no goal for a club the viewer can't see (#1092)", async () => {
    const badges: GoalBadge[] = [                                  // F409-2: the schema now allows these nulls
      { kind: "FINISHER", clubId: null, clubSlug: null, clubName: null, goalTitle: null },
      { kind: "STREAK_7", clubId: null, clubSlug: null, clubName: null, goalTitle: null, cadence: "DAILY" },
      { kind: "FIRST_FINISH", clubId: "c1", clubSlug: "chess", clubName: "Chess Club" },
    ];
    vi.mocked(api.GET).mockResolvedValue({ data: { badges } } as never);   // the mock's own type, as everywhere
    wrap(<BadgeList userId="u1" />);
    expect(await screen.findByText("Finished 5 goals in a club")).toBeTruthy();
    expect(screen.getByText("7 days in a row")).toBeTruthy();
    expect(screen.getAllByText("· A club badge", { exact: false })).toHaveLength(1);   // F409-3: not after "in a club"
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/c/chess"]);
  });

  it("words follow the design: the goal when known, days or weeks for streaks", () => {
    expect(describeBadge({ kind: "EARLY_BIRD", clubName: "Chess Club", goalTitle: "Read Dune" }).says).toBe("Finished Read Dune 3 days early");
    expect(describeBadge({ kind: "STREAK_7", clubName: "Chess Club", goalTitle: "Code 30 min", cadence: "DAILY" }))
      .toEqual({ name: "7-day streak", says: "7 days in a row: Code 30 min, Chess Club" });
    expect(describeBadge({ kind: "STREAK_30", clubName: "Chess Club", goalTitle: "Run", cadence: "WEEKLY" }).name).toBe("30-week streak");
    expect(describeBadge({ kind: "FIRST_FINISH", clubName: "Chess Club" }).says).toBe("Finished a first goal in Chess Club");
  });

  it("shows nothing without badges, and the setting saves", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { shown: true, badges: [] } } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: { shown: false, badges: [] } } as never);
    wrap(<><BadgeList userId="me" /><BadgeSettings userId="me" /></>);
    const toggle = await screen.findByRole("switch", { name: "Show my badges on my profile" });     // R7B-10: its own name
    await waitFor(() => expect(toggle.getAttribute("aria-disabled") ?? toggle.getAttribute("data-disabled")).toBeNull());
    expect(screen.queryByText("Badges")).toBeNull();
    fireEvent.click(toggle);
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/badges/settings", { body: { shown: false } }));
  });

  it("a system row names the person, with an icon and no actions", () => {
    wrap(<SystemRow kind="GOAL_FINISHED" person={{ login: "ana", displayName: "Ana" }} body="finished Read Dune" />);
    expect(screen.getByRole("link", { name: "Profile of Ana" })).toBeTruthy();
    expect(screen.getByText(/finished Read Dune/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
