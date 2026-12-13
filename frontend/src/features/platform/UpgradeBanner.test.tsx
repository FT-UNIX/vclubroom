import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { TestRouter } from "@/shared/navigation/testing";
import { announcesSessionEnd, sessionEndLine } from "./announcement";
import { UpgradeBanner } from "./UpgradeBanner";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

const END = "2027-01-12T10:00:00Z";                      // Tue 12 Jan, 10:00 in Lisbon (winter: UTC+0)
const LINE = "On Tue 12 Jan at 10:00, everyone needs to log in again once. Your messages, clubs and settings stay.";

function renderAt(url: string, endAt: string | null = END) {
  return render(<QueryClientProvider client={new QueryClient()}>
    <TestRouter url={url}><UpgradeBanner personId="u1" endAt={endAt} /></TestRouter>
  </QueryClientProvider>);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.mocked(api.GET).mockResolvedValue({ data: { cutAt: "2027-01-05T10:00:00Z", sessionsEndAt: END, version: "1.5.0" } } as never);
  localStorage.clear();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

describe("the session-end banner (AN-1, #1236)", () => {
  it("is shown in the 24 h before the session end, and not before or after", () => {
    expect(announcesSessionEnd(END, new Date("2027-01-11T09:59:00Z"))).toBe(false);
    expect(announcesSessionEnd(END, new Date("2027-01-11T10:00:00Z"))).toBe(true);
    expect(announcesSessionEnd(END, new Date("2027-01-12T09:59:00Z"))).toBe(true);
    expect(announcesSessionEnd(END, new Date("2027-01-12T10:00:00Z"))).toBe(false);
    expect(announcesSessionEnd(null)).toBe(false);
    expect(sessionEndLine(END)).toBe(LINE);
  });

  it("says when everyone logs in again, and comes back the next day after Dismiss", async () => {
    vi.setSystemTime(new Date("2027-01-11T12:00:00Z"));
    renderAt("/");
    expect((await screen.findByRole("status")).textContent).toBe(LINE);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss until tomorrow" }));
    expect(screen.queryByText(LINE)).toBeNull();
    cleanup();

    renderAt("/");                                      // later the same day: still hidden
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByText(LINE)).toBeNull();
    cleanup();

    vi.setSystemTime(new Date("2027-01-12T08:00:00Z"));     // the next day, before the end
    renderAt("/");
    expect(await screen.findByText(LINE)).toBeTruthy();
  });

  it("shows nothing for a login that doesn't end then (sessionEndsAt null, AN1-1)", async () => {
    vi.setSystemTime(new Date("2027-01-11T12:00:00Z"));
    renderAt("/", null);
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("isn't shown on /status, Log in or admin Health", async () => {
    vi.setSystemTime(new Date("2027-01-11T12:00:00Z"));
    for (const url of ["/status", "/login", "/admin/health"]) {
      renderAt(url);
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByText(LINE)).toBeNull();
      cleanup();
    }
  });
});
