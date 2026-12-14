import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter, type TestRouterHandle } from "@/shared/navigation/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDateClock } from "@/shared/lib/dates";
import { api } from "@/shared/api/client";
import type { ClubEvent } from "./api";
import { EventDialog } from "./EventDialog";
import { ApiError } from "@/shared/api/errors";

beforeEach(() => setDateClock(() => new Date("2026-12-14T12:00:00Z")));   // PT-28: "this year" is 2026 here
afterEach(() => setDateClock(null));

let router: TestRouterHandle;

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/features/media", () => ({ MediaPicker: () => <p>cover picker</p> }));

const spaces = [
  { id: "s1", name: "General", readLevel: "PUBLIC", archived: false, channels: [] },
  { id: "s2", name: "Board room", readLevel: "CLUB_MEMBERS", archived: false, channels: [] },
];

function renderDialog(event?: ClubEvent) {
  vi.mocked(api.GET).mockResolvedValue({ data: spaces } as never);
  vi.mocked(api.POST).mockResolvedValue({ data: { id: "e1", title: "Blitz night" } } as never);
  vi.mocked(api.PATCH).mockResolvedValue({ data: { ...event, title: "Blitz night (moved)" } } as never);
  render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/c/chess/events" path="/c/chess/events" routes={{ "/events/:eventId": <p>event page</p> }} onReady={(handle) => { router = handle; }}><EventDialog clubId="c1" event={event} open onOpenChange={() => {}} /></TestRouter></QueryClientProvider>);
  return router;
}

const type = (label: string, value: string) => {
  // R8C-7: Starts and Ends are a day-first date field and a 24-hour time field
  if (/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    const [day, time] = value.split("T") as [string, string];
    fireEvent.change(screen.getByLabelText(label), { target: { value: day.split("-").reverse().join("/") } });
    fireEvent.change(screen.getByLabelText(`${label}, time`), { target: { value: time } });
    return;
  }
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// The dialog loads the spaces, then renders and validates a whole form: on a busy test worker that can take longer
// than the defaults (1 s for a lookup, 5 s for a test).
const SLOW = 10_000;

describe("EventDialog", () => {
  it("schedules in the first space, says who will see it, then opens the event", async () => {
    const router = renderDialog();

    expect(await screen.findByText("Everyone can see this event, members or not.", {}, { timeout: 3000 })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Schedule event" }));
    expect(await screen.findByText("Give the event a title.")).toBeTruthy();       // nothing sent yet
    type("Title", "Blitz night");
    type("Starts", "2026-10-23T18:00");
    type("Ends", "2026-10-23T21:00");
    fireEvent.click(screen.getByRole("button", { name: "Schedule event" }));

    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/clubs/{clubId}/events", {
      params: { path: { clubId: "c1" } },
      body: { spaceId: "s1", title: "Blitz night", startsAt: "2026-10-23T17:00:00.000Z", endsAt: "2026-10-23T20:00:00.000Z" },
    }));
    await waitFor(() => expect(router.location().pathname).toBe("/events/e1"));
  }, SLOW);

  it("says a failed save in its own words, never the error's message (FC2-7)", async () => {
    renderDialog();
    vi.mocked(api.POST).mockRejectedValue(new Error("e.map is not a function"));    // not a TypeError: that reads as offline
    await screen.findByText("Everyone can see this event, members or not.", {}, { timeout: 3000 });
    type("Title", "Blitz night");
    type("Starts", "2026-10-23T18:00");
    type("Ends", "2026-10-23T21:00");
    fireEvent.click(screen.getByRole("button", { name: "Schedule event" }));

    const failed = await screen.findByText("Couldn't schedule the event. Try again.");
    expect(screen.queryByText(/is not a function/)).toBeNull();
    // PH-3: in the sticky footer, with the buttons; everything typed stays
    expect(failed.closest('[data-slot="dialog-footer"]')).toBeTruthy();
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Blitz night");
  }, SLOW);

  it("says the space no longer lets them schedule, keeping what they typed (EV-4, #1585)", async () => {
    renderDialog();
    vi.mocked(api.POST).mockRejectedValue(new ApiError(403, { status: 403, code: "SPACE_WRITE_DENIED" } as never));
    await screen.findByText("Everyone can see this event, members or not.", {}, { timeout: 3000 });
    type("Title", "Blitz night");
    type("Starts", "2026-10-23T18:00");
    type("Ends", "2026-10-23T21:00");
    fireEvent.click(screen.getByRole("button", { name: "Schedule event" }));
    expect(await screen.findByText("You can't schedule events in this space any more.")).toBeTruthy();
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Blitz night");
    expect(screen.getByRole("button", { name: "Schedule event" })).toBeTruthy();         // the dialog stays open
    // P1585-2: the spaces are read again, so the picker offers where they still can schedule
    await waitFor(() => expect((vi.mocked(api.GET).mock.calls as unknown as [string][]).filter(([path]) => path === "/api/clubs/{clubId}/spaces").length).toBeGreaterThan(1));
  }, SLOW);

  it("edits every field but the space", async () => {
    renderDialog({
      id: "e1", spaceId: "s2", title: "Blitz night", location: "Cluster 2",
      startsAt: "2026-10-23T17:00:00Z", endsAt: "2026-10-23T20:00:00Z",
    });

    expect(await screen.findByText("Only club members can see this event.", {}, { timeout: 3000 })).toBeTruthy();
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Blitz night");
    expect((screen.getByLabelText("Starts") as HTMLInputElement).value).toBe("23/10/2026");
    expect((screen.getByLabelText("Starts, time") as HTMLInputElement).value).toBe("18:00");
    expect(screen.getByText("Fri 23 Oct, 18:00")).toBeTruthy();                            // said back in words
    expect(screen.queryByText("cover picker")).toBeNull();
    type("Title", "Blitz night (moved)");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(api.PATCH).toHaveBeenCalledWith("/api/events/{eventId}", {
      params: { path: { eventId: "e1" } },
      body: { title: "Blitz night (moved)", location: "Cluster 2", startsAt: "2026-10-23T17:00:00.000Z", endsAt: "2026-10-23T20:00:00.000Z" },
    }));
  }, SLOW);
});
