import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { TestRouter } from "@/shared/navigation/testing";
import { QuietClubNudge, quietFor } from "./QuietClubNudge";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

const now = Date.parse("2026-12-13T12:00:00Z");
const daysAgo = (days: number) => new Date(now - days * 86_400_000).toISOString();

function renderNudge(lastActivityAt: string, onPlan?: () => void, foundedAt = daysAgo(400)) {
  vi.mocked(api.GET).mockResolvedValue({ data: { slug: "robot-lab", lastActivityAt, foundedAt } } as never);
  render(
    <QueryClientProvider client={new QueryClient()}><TestRouter>
      <QuietClubNudge clubId="c1" slug="robot-lab" name="Robot Lab" writeTo="/c/robot-lab/s/main/general" onPlan={onPlan} now={now} />
    </TestRouter></QueryClientProvider>,
  );
}

afterEach(() => { cleanup(); vi.clearAllMocks(); localStorage.clear(); });

describe("the quiet-club card (QS-3, #1181)", () => {
  it("tells an owner after 21 quiet days, with Plan an event and Write a post", async () => {
    const onPlan = vi.fn();
    renderNudge(daysAgo(22), onPlan);
    expect(await screen.findByText("Robot Lab has been quiet for 3 weeks.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Plan an event" }));
    expect(onPlan).toHaveBeenCalledOnce();
    expect(screen.getByRole("link", { name: "Write a post" }).getAttribute("href")).toBe("/c/robot-lab/s/main/general");
  });

  it("never shows for a club under 30 days old, which has the Set up card", async () => {
    renderNudge(daysAgo(25), undefined, daysAgo(29));
    await screen.findByLabelText("A quiet club").catch(() => null);
    expect(screen.queryByText(/has been quiet/)).toBeNull();
    cleanup();
    renderNudge(daysAgo(25), undefined, daysAgo(31));
    expect(await screen.findByText("Robot Lab has been quiet for 3 weeks.")).toBeTruthy();
  });

  it("stays away before 21 days, and for 21 days after Not now", async () => {
    renderNudge(daysAgo(20));
    await screen.findByLabelText("A quiet club").catch(() => null);
    expect(screen.queryByText(/has been quiet/)).toBeNull();
    cleanup();

    renderNudge(daysAgo(40));
    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    expect(screen.queryByText(/has been quiet/)).toBeNull();
    cleanup();
    renderNudge(daysAgo(40));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/has been quiet/)).toBeNull();
  });

  it("says weeks, then months", () => {
    expect(quietFor(21)).toBe("3 weeks");
    expect(quietFor(45)).toBe("6 weeks");
    expect(quietFor(75)).toBe("2 months");
  });
});
