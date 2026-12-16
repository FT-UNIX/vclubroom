import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDateClock } from "@/shared/lib/dates";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { EventPage, isStreetAddress, startsWithinADay } from "./EventPage";

beforeEach(() => setDateClock(() => new Date("2026-12-14T12:00:00Z")));   // PT-28: "this year" is 2026 here
afterEach(() => setDateClock(null));

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const blitz = {
  id: "e1", clubId: "c1", clubSlug: "chess", clubName: "Chess Club", spaceId: "s1", title: "Blitz night",
  description: "Bring a **clock**", location: "Cluster 2", startsAt: "2026-10-23T17:00:00Z", endsAt: "2026-10-23T20:00:00Z",
  status: "SCHEDULED", canManage: true,
};

const attendees = [
  { user: { id: "u1", login: "ada", displayName: "Ada Lopes" }, status: "GOING" },
  { user: { id: "u2", login: "bob", displayName: "Bob Martins" }, status: "INTERESTED" },
];

function renderPage(event: object | ApiError) {
  vi.mocked(api.GET).mockImplementation(((path: string) => path === "/api/events/{eventId}"
    ? (event instanceof ApiError ? Promise.reject(event) : Promise.resolve({ data: event }))
    : Promise.resolve({ data: path === "/api/events/{eventId}/attendees" ? attendees : [] })) as never);
  vi.mocked(api.POST).mockResolvedValue({ data: { ...blitz, status: "CANCELLED", cancelReason: "Room taken", canManage: false } } as never);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter url="/events/e1" path="/events/:eventId"><EventPage /></TestRouter></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("EventPage", () => {
  it("shows when, where and what, in Lisbon time", async () => {
    renderPage({ ...blitz, canManage: false });

    expect(await screen.findByRole("heading", { name: "Blitz night" })).toBeTruthy();
    expect(screen.getByText("Fri 23 Oct, 18:00 – 21:00")).toBeTruthy();
    expect(screen.getByText("Cluster 2")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /in Maps/ })).toBeNull();          // a campus room, not an address (design QA)
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true, writable: true });
    fireEvent.click(screen.getByRole("button", { name: "Copy the place: Cluster 2" }));
    expect(writeText).toHaveBeenCalledWith("Cluster 2");
    expect((await screen.findByText("clock")).tagName).toBe("STRONG");
    expect(screen.getByRole("link", { name: "Chess Club" }).getAttribute("href")).toBe("/c/chess");
    expect(await screen.findByText("Ada Lopes")).toBeTruthy();                              // who's coming (E11-S03)
    expect(screen.getByText("Maybe")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("tells someone not going that the link comes with Going (#1119)", async () => {
    renderPage({ ...blitz, canManage: false, hasOnlineUrl: true, canRsvp: true, endsAt: "2099-10-23T20:00:00Z" });
    expect(await screen.findByText("Answer Going to see the link")).toBeTruthy();
    cleanup();
    renderPage({ ...blitz, canManage: false, hasOnlineUrl: true, onlineUrl: "https://meet.example/blitz" });
    expect((await screen.findByRole("link", { name: "Join online · meet.example" })).getAttribute("href")).toBe("https://meet.example/blitz");
    expect(screen.queryByText("Answer Going to see the link")).toBeNull();
  });

  it("says only Online once answering can't get the link (F352-1)", async () => {
    renderPage({ ...blitz, canManage: false, hasOnlineUrl: true, canRsvp: false });
    expect(await screen.findByText("Online")).toBeTruthy();
    expect(screen.queryByText("Answer Going to see the link")).toBeNull();
  });

  it("lets a manager cancel it with a reason; it stays, struck through", async () => {
    renderPage({ ...blitz, startsAt: "2099-10-23T17:00:00Z", endsAt: "2099-10-23T20:00:00Z" });    // still to come (#1432)

    fireEvent.click(await screen.findByRole("button", { name: "Cancel event" }));
    fireEvent.change(screen.getByLabelText("Reason (optional)"), { target: { value: "Room taken" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Cancel event" }).at(-1)!);

    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/events/{eventId}/cancel",
      { params: { path: { eventId: "e1" } }, body: { reason: "Room taken" } }));
    expect(await screen.findByText("This event was cancelled")).toBeTruthy();
    expect(screen.getByText("Room taken")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Blitz night" }).className).toContain("line-through");
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("answers the same for an event you can't read and one that doesn't exist (WQ-4)", async () => {
    renderPage(new ApiError(403, { status: 403, code: "SPACE_READ_DENIED" }));
    expect(await screen.findByText("This event isn't available.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "← Calendar" }).getAttribute("href")).toBe("/calendar");
    cleanup();
    renderPage(new ApiError(404, { status: 404, code: "NOT_FOUND" }));
    expect(await screen.findByText("This event isn't available.")).toBeTruthy();
  });

  it("says it couldn't load, with Try again, on another failure, never the crash page (F370-3)", async () => {
    renderPage(new ApiError(500, { status: 500 }));
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't load this event");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("Maps beside a place (design QA, #343)", () => {
  it("is offered for a street address, never for a room on campus", () => {
    for (const address of ["Rua Augusta 24, Lisboa", "R. do Ouro 5", "Av. da Liberdade 110", "avenida de Roma 3", "Praça do Comércio",
      "Largo do Carmo", "Tv. da Glória 2", "Calçada do Combro 30", "Rotunda do Relógio", "Beco do Forno", "Abbey Road",
      "Baker Street", "1100-148 Lisboa", "Fábrica 12, Lisboa"]) {
      expect(isStreetAddress(address), address).toBe(true);
    }
    for (const room of ["Cluster 2", "Auditorium", "Lab 2", "Kitchen", "Room 3.14", "Ruaxyz hall", "Broadway Lab", "", "  ",
      "https://meet.example/rua-augusta", "www.largo.pt"]) {
      expect(isStreetAddress(room), room).toBe(false);
    }
  });

  it("points the people running it to the club's chat from 24 h before (EV-3, ED-12)", async () => {
    const soon = new Date(Date.now() + 3 * 3_600_000).toISOString();
    renderPage({ ...blitz, startsAt: soon, endsAt: new Date(Date.now() + 5 * 3_600_000).toISOString() });
    expect(await screen.findByText("Need to tell people something? Post in the club's chat, so people coming see it.", {}, { timeout: 3000 })).toBeTruthy();
    expect(startsWithinADay(soon)).toBe(true);
    expect(startsWithinADay(new Date(Date.now() + 25 * 3_600_000).toISOString())).toBe(false);
    expect(startsWithinADay(new Date(Date.now() - 60_000).toISOString())).toBe(false);
  });

  it("has nothing to manage once cancelled, and keeps Edit but not Cancel once ended (#1432)", async () => {
    renderPage({ ...blitz, status: "CANCELLED" });
    expect(await screen.findByText("This event was cancelled")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel event" })).toBeNull();
    cleanup();
    renderPage({ ...blitz, startsAt: "2020-10-23T18:00:00Z", endsAt: "2020-10-23T20:00:00Z" });
    expect(await screen.findByRole("button", { name: "Edit" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel event" })).toBeNull();
  });
});
