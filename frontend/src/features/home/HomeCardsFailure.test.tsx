import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HomeCards } from "./HomeCards";

vi.mock("@/features/membership", () => ({
  useMyInvitations: () => ({ data: undefined, isError: true, refetch: vi.fn(), isRefetching: false }),
  OwnershipInvitations: () => <p>an invitation</p>,
}));
vi.mock("@/features/presence", () => ({ useBusyForDays: () => false, BusyHomeCard: () => null }));
vi.mock("./UpdatedHomeCard", () => ({ useUpdateCardDue: () => false, UpdatedHomeCard: () => null }));

describe("Home's cards when invitations can't be checked (F379-2)", () => {
  it("says so with Try again, since the top bar leaves invitations to Home", () => {
    render(<HomeCards />);
    expect(screen.getByRole("alert").textContent).toContain("Couldn't load your invitations.");
    expect(screen.getByRole("button", { name: /Try again/ })).toBeTruthy();
  });
});
