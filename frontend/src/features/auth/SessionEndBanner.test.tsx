import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDateClock } from "@/shared/lib/dates";
import { setSignedInAs } from "@/shared/lib/signedInAs";
import { TestRouter } from "@/shared/navigation/testing";
import { SessionEndBanner, sessionEndBannerDue } from "./SessionEndBanner";

beforeEach(() => setDateClock(() => new Date("2026-12-14T12:00:00Z")));   // PT-28: "this year" is 2026 here
afterEach(() => setDateClock(null));

const END = "2027-01-12T10:00:00Z";                    // Tue 12 Jan, 10:00 in Lisbon (winter: UTC)
const before = (hours: number) => Date.parse(END) - hours * 3_600_000;

function renderBanner(now: number, url = "/", me: object = { id: "u1", login: "ana", sessionEndsAt: END }) {
  const client = new QueryClient();
  client.setQueryData(["me"], me);
  render(<QueryClientProvider client={client}><TestRouter url={url}><SessionEndBanner now={now} /><main id="main" tabIndex={-1} /></TestRouter></QueryClientProvider>);
}

afterEach(() => { cleanup(); localStorage.clear(); setSignedInAs(undefined); });

describe("the session-end banner (AN-1, #1236)", () => {
  it("shows in the 24 h before carried-over logins end, saying when", () => {
    setSignedInAs("u1");
    renderBanner(before(3));
    expect(screen.getByRole("status").textContent?.replace(/\s+/g, " "))
      .toBe("On Tue 12 Jan 2027 at 10:00, everyone needs to log in again once. Your messages, clubs and settings stay.");
  });

  it("isn't there before the 24 h, after the end, without the date, or on /status and Log in", () => {
    expect(sessionEndBannerDue(END, before(25))).toBe(false);
    expect(sessionEndBannerDue(END, before(-1))).toBe(false);
    renderBanner(before(3), "/", { id: "u1", login: "ana" });
    expect(screen.queryByRole("status")).toBeNull();
    cleanup();
    renderBanner(before(3), "/status");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("hides until tomorrow on this device once dismissed, with focus on the page", async () => {
    setSignedInAs("u1");
    renderBanner(before(20));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("status")).toBeNull();
    await waitFor(() => expect(document.activeElement?.id).toBe("main"));                // PB-1: never the body
    cleanup();
    renderBanner(before(19));                            // the same Lisbon day
    expect(screen.queryByRole("status")).toBeNull();
    cleanup();
    renderBanner(before(3));                             // the next day (12 Jan)
    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("appears in a tab left open when the 24 h start (PB-2)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      vi.setSystemTime(before(25));
      setSignedInAs("u1");
      const client = new QueryClient();
      client.setQueryData(["me"], { id: "u1", login: "ana", sessionEndsAt: END });
      render(<QueryClientProvider client={client}><TestRouter url="/"><SessionEndBanner /></TestRouter></QueryClientProvider>);
      expect(screen.queryByRole("status")).toBeNull();
      await act(async () => { vi.advanceTimersByTime(3_600_000 + 2_000); });
      expect(screen.getByRole("status")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});
