import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { toast } from "sonner";
import type { ClubEvent } from "./api";
import { RsvpButtons } from "./RsvpButtons";

vi.mock("@/shared/api/client", () => ({ api: { PUT: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const blitz: ClubEvent = { id: "e1", title: "Blitz night", status: "SCHEDULED", going: 2, interested: 1, canRsvp: true };

function renderButtons(event: ClubEvent) {
  render(<QueryClientProvider client={new QueryClient()}><RsvpButtons event={event} /></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("RsvpButtons", () => {
  it("answers with the counts, and pressing the current answer takes it back", async () => {
    vi.mocked(api.PUT).mockResolvedValue({ data: { ...blitz, going: 3, myRsvp: "GOING" } } as never);
    vi.mocked(api.DELETE).mockResolvedValue({ data: blitz } as never);
    renderButtons(blitz);

    const going = screen.getByRole("button", { name: "Going, 2" });
    expect(going.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("button", { name: "Interested, 1" })).toBeTruthy();
    fireEvent.click(going);
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/events/{eventId}/rsvp",
      { params: { path: { eventId: "e1" } }, body: { status: "GOING" } }));

    cleanup();
    renderButtons({ ...blitz, going: 3, myRsvp: "GOING" });
    const mine = screen.getByRole("button", { name: "Going, 3" });
    expect(mine.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(mine);
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/events/{eventId}/rsvp", { params: { path: { eventId: "e1" } } }));
  });

  it("says why an answer failed under the buttons, never as a toast (XP-1, EA-1)", async () => {
    vi.mocked(api.PUT).mockRejectedValueOnce(new ApiError(422, { status: 422, code: "RSVP_CLOSED", detail: "Closed." }))
      .mockRejectedValueOnce(new ApiError(500, { status: 500, detail: "boom" }));
    renderButtons(blitz);

    fireEvent.click(screen.getByRole("button", { name: "Going, 2" }));
    const line = await screen.findByRole("alert");
    await waitFor(() => expect(line.textContent).toBe("Answers are closed for this event."));
    expect(screen.getByRole("group", { name: "Your answer" }).getAttribute("aria-describedby")).toBe(line.id);
    fireEvent.click(screen.getByRole("button", { name: "Going, 2" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Couldn't save your answer. Try again."));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("says offline under the buttons only when the page loaded offline (EA-3)", () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    renderButtons(blitz);
    expect(screen.getByRole("alert").textContent).toBe("You're offline.");
    expect(screen.getByRole("button", { name: "Going, 2" }).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Going, 2" }));
    expect(api.PUT).not.toHaveBeenCalled();
    online.mockRestore();
  });

  it("keeps the answer and offers Try again when the connection drops mid-save", async () => {
    renderButtons(blitz);
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    vi.mocked(api.PUT).mockRejectedValue(new TypeError("Failed to fetch"));
    fireEvent.click(screen.getByRole("button", { name: "Going, 2" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("You're offline. We'll try again when you're back.",
      expect.objectContaining({ action: expect.objectContaining({ label: "Try again" }) })));
    expect(screen.getByRole("button", { name: "Going, 2" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("alert").textContent).toBe("");
    online.mockRestore();
  });

  it("is closed once the event is over", () => {
    renderButtons({ ...blitz, canRsvp: false });
    expect(screen.queryByRole("group", { name: "Your answer" })).toBeNull();
    expect(screen.getByText("This event is over. 2 went, 1 were interested.")).toBeTruthy();
  });
});
