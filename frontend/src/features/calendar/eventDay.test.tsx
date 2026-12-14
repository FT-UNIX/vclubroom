import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClubEvent } from "./api";
import { rowsByDay } from "./CalendarList";
import { told } from "./EventPage";
import { RsvpButtons } from "./RsvpButtons";

vi.mock("@/shared/api/client", () => ({ api: { PUT: vi.fn(), DELETE: vi.fn() } }));

afterEach(cleanup);

describe("event day (#1197)", () => {
  it("says who a cancellation tells (ED-2)", () => {
    expect(told({ going: 40, interested: 10 } as ClubEvent)).toMatch(/^40 going and 10 who said Maybe are told now by notification and email\./);
    expect(told({ going: 1 } as ClubEvent)).toMatch(/^1 going is told now/);
    expect(told({} as ClubEvent)).toMatch(/^The event stays visible/);
  });

  it("closes a cancelled event's answers without saying people went (ED-2)", () => {
    render(<QueryClientProvider client={new QueryClient()}><RsvpButtons event={{ id: "e1", status: "CANCELLED", going: 40, canRsvp: false }} /></QueryClientProvider>);
    expect(screen.getByText("Cancelled. Answers are closed.")).toBeTruthy();
    expect(screen.queryByText(/went/)).toBeNull();
  });

  it("shows the place in calendar rows (ED-3)", () => {
    const [[, rows]] = rowsByDay([{ id: "e1", title: "Robot Night", start: "2026-12-17T18:00:00Z", location: "Lab 3", clubName: "Robot Lab" }], [], "2026-12");
    expect(rows![0]!.place).toBe("Lab 3");
  });
});
