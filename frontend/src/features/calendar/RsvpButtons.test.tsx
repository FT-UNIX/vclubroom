import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { toast } from "sonner";
import { announce } from "@/shared/lib/announce";
import type { ClubEvent } from "./api";
import { RsvpButtons } from "./RsvpButtons";

vi.mock("@/shared/api/client", () => ({ api: { PUT: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/shared/lib/announce", () => ({ announce: vi.fn() }));

const blitz: ClubEvent = { id: "e1", title: "Blitz night", status: "SCHEDULED", going: 2, interested: 1, canRsvp: true };

function renderButtons(event: ClubEvent) {
  render(<QueryClientProvider client={new QueryClient()}><RsvpButtons event={event} /></QueryClientProvider>);
}

afterEach(() => {
  onlineManager.setOnline(true);                  // an "offline" event in one test would pause the next one's saves
  cleanup();
  vi.clearAllMocks();
});

describe("RsvpButtons", () => {
  it("shows the answer and its count at once, and puts them back if saving fails (#1176)", async () => {
    let fail!: (value: unknown) => void;
    vi.mocked(api.PUT).mockReturnValue(new Promise((resolve) => { fail = resolve; }) as never);
    renderButtons(blitz);
    fireEvent.click(screen.getByRole("button", { name: "Going, 2" }));
    const going = await screen.findByRole("button", { name: "Going, 3" });
    expect(going.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Maybe, 1" }));         // ignored while saving
    expect(api.PUT).toHaveBeenCalledOnce();
    fail({ error: { detail: "Answers are closed." } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Going, 2" }).getAttribute("aria-pressed")).toBe("false"));
  });

  it("answers with the counts, and pressing the current answer takes it back", async () => {
    vi.mocked(api.PUT).mockResolvedValue({ data: { ...blitz, going: 3, myRsvp: "GOING" } } as never);
    vi.mocked(api.DELETE).mockResolvedValue({ data: blitz } as never);
    renderButtons(blitz);

    const going = screen.getByRole("button", { name: "Going, 2" });
    expect(going.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("button", { name: "Maybe, 1" })).toBeTruthy();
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

  it("uses Going, Maybe and Can't go, and says what Maybe and Can't go mean once chosen (#1260)", () => {
    renderButtons({ ...blitz, myRsvp: "INTERESTED" });
    expect(screen.getByRole("button", { name: "Can't go" })).toBeTruthy();
    expect(screen.getByText("You might go.")).toBeTruthy();
    const maybe = screen.getByRole("button", { pressed: true });                       // F381-1: the answer reads its meaning
    expect(document.getElementById(maybe.getAttribute("aria-describedby") ?? "")?.textContent).toBe("You might go.");
    cleanup();
    renderButtons({ ...blitz, myRsvp: "NOT_GOING" });
    expect(screen.getByText("You can't go.")).toBeTruthy();
    expect(screen.queryByText(/Interested|Not going/)).toBeNull();
  });

  it("says the meaning in one polite region that is replaced, never stacked (KA-1)", () => {
    const client = new QueryClient();
    const { rerender } = render(<QueryClientProvider client={client}><RsvpButtons event={{ ...blitz, myRsvp: "INTERESTED" }} /></QueryClientProvider>);
    const region = screen.getByRole("status");
    expect(region.textContent).toBe("You might go.");
    rerender(<QueryClientProvider client={client}><RsvpButtons event={{ ...blitz, myRsvp: "NOT_GOING" }} /></QueryClientProvider>);
    expect(screen.getAllByRole("status")).toEqual([region]);                                      // the same element
    expect(region.textContent).toBe("You can't go.");
    rerender(<QueryClientProvider client={client}><RsvpButtons event={{ ...blitz, myRsvp: "GOING" }} /></QueryClientProvider>);
    expect(region.textContent).toBe("");
  });

  it("says an event that's gone isn't available, with no Try again (F393-1)", async () => {
    vi.mocked(api.PUT).mockRejectedValueOnce(new ApiError(404, { status: 404 }));
    renderButtons(blitz);
    fireEvent.click(screen.getByRole("button", { name: "Going, 2" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("This event isn't available."));
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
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
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Couldn't save your answer."));
    expect(toast.error).not.toHaveBeenCalled();
    // Q393-3: the generic failure has its Try again, which saves the same answer again
    vi.mocked(api.PUT).mockClear().mockResolvedValue({ data: { ...blitz, going: 3, myRsvp: "GOING" } } as never);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/events/{eventId}/rsvp", expect.objectContaining({ body: { status: "GOING" } })));
  });

  it("refreshes the event after a refused answer, and a good answer clears the line (F393-1, F393-2)", async () => {
    const client = new QueryClient();
    const refresh = vi.spyOn(client, "invalidateQueries");
    vi.mocked(api.PUT).mockRejectedValueOnce(new ApiError(500, { status: 500, detail: "boom" }))
      .mockResolvedValueOnce({ data: { ...blitz, going: 3, myRsvp: "GOING" } } as never);
    render(<QueryClientProvider client={client}><RsvpButtons event={blitz} /></QueryClientProvider>);

    fireEvent.click(screen.getByRole("button", { name: "Going, 2" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Couldn't save your answer."));
    expect(refresh).toHaveBeenCalledWith({ queryKey: ["event", "e1"] });
    fireEvent.click(screen.getByRole("button", { name: "Going, 2" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(""));
  });

  it("spins only the tapped button and greys none (Q393-4)", async () => {
    vi.mocked(api.PUT).mockReturnValue(new Promise(() => {}) as never);
    renderButtons(blitz);
    fireEvent.click(screen.getByRole("button", { name: "Going, 2" }));
    // #1176: the count moves with the answer while it saves
    await waitFor(() => expect(screen.getByRole("button", { name: "Going, 3" }).getAttribute("aria-busy")).toBe("true"));
    for (const name of ["Going, 3", /^Maybe/, /^Can't go/]) {
      const button = screen.getByRole("button", { name });
      expect(button.hasAttribute("disabled")).toBe(false);
    }
    expect(screen.getByRole("button", { name: /^Maybe/ }).getAttribute("aria-busy")).toBeNull();
  });

  it("says offline under the buttons while offline, and lets go once back (EA-3, Q393-1)", () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    renderButtons(blitz);
    expect(screen.getByText("You're offline.")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("");                           // F393-2: shown, not an alert
    // HP-1: only the app banner speaks; the line is never live, and describes the answers instead
    const line = screen.getByText("You're offline.");
    expect(line.closest("[role=status], [role=alert], [aria-live]")).toBeNull();
    expect(screen.getByRole("group", { name: "Your answer" }).getAttribute("aria-describedby")).toBe(line.id);
    expect(screen.getByRole("button", { name: "Going, 2" }).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Going, 2" }));
    expect(api.PUT).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event("online")); });
    expect(screen.queryByText("You're offline.")).toBeNull();
    expect(screen.getByRole("button", { name: "Going, 2" }).getAttribute("aria-disabled")).toBeNull();
    online.mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event("offline")); });                                  // and after load too
    expect(screen.getByText("You're offline.")).toBeTruthy();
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
    // Q393-2: one waiting answer, saved as the value chosen (not toggled), once, when the connection is back
    vi.mocked(api.PUT).mockClear().mockResolvedValue({ data: { ...blitz, going: 3, myRsvp: "GOING" } } as never);
    online.mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event("online")); });
    act(() => { window.dispatchEvent(new Event("online")); });
    await waitFor(() => expect(api.PUT).toHaveBeenCalledTimes(1));
    expect(api.PUT).toHaveBeenCalledWith("/api/events/{eventId}/rsvp", expect.objectContaining({ body: { status: "GOING" } }));
    expect(api.DELETE).not.toHaveBeenCalled();
    online.mockRestore();
  });

  // AX-8: each change is heard exactly once: Going and a removed answer through announce, Maybe and Can't go through
  // their meaning region (KA-1), never both
  const changes: [string, ClubEvent["myRsvp"], string, ClubEvent["myRsvp"], string][] = [
    ["none to Going", undefined, "Going", "GOING", "Going. Added to your events."],
    ["Going to Maybe", "GOING", "Maybe", "INTERESTED", "You might go."],
    ["Maybe to Going", "INTERESTED", "Going", "GOING", "Going. Added to your events."],
    ["Can't go to none", "NOT_GOING", "Can't go", undefined, "Answer removed."],
  ];
  it.each(changes)("says %s exactly once (AX-8)", async (_, before, press, after, said) => {
    vi.mocked(api.PUT).mockResolvedValue({ data: { ...blitz, myRsvp: after } } as never);
    vi.mocked(api.DELETE).mockResolvedValue({ data: { ...blitz, myRsvp: null } } as never);
    const client = new QueryClient();
    const view = (myRsvp: ClubEvent["myRsvp"]) => <QueryClientProvider client={client}><RsvpButtons event={{ ...blitz, myRsvp }} /></QueryClientProvider>;
    const { rerender } = render(view(before));
    const region = screen.getByRole("status");
    const was = region.textContent;

    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${press}`) }));
    await waitFor(() => expect((after ? api.PUT : api.DELETE)).toHaveBeenCalledOnce());
    await act(async () => {});                                                        // the save settles
    rerender(view(after));                                                            // the page's event, as saved

    const heard = [...vi.mocked(announce).mock.calls.map(([line]) => line), ...(region.textContent !== was && region.textContent ? [region.textContent] : [])];
    expect(heard).toEqual([said]);
  });

  it("is closed once the event is over", () => {
    renderButtons({ ...blitz, canRsvp: false });
    expect(screen.queryByRole("group", { name: "Your answer" })).toBeNull();
    expect(screen.getByText("Ended. 2 said they'd go.")).toBeTruthy();
  });

  it("says only Ended. when nobody said they'd go (F370-1)", () => {
    renderButtons({ ...blitz, canRsvp: false, going: 0 });
    expect(screen.getByText("Ended.")).toBeTruthy();
  });

  it("says the club is archived when that's why answers are closed (EV-1)", () => {
    render(<QueryClientProvider client={new QueryClient()}><RsvpButtons event={{ ...blitz, canRsvp: false }} archivedClub="Robot Lab" /></QueryClientProvider>);
    expect(screen.getByText(/^Robot Lab is archived, so answers are closed\./)).toBeTruthy();
  });
});
