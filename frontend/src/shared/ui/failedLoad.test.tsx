import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { failedLoad } from "./failedLoad";

afterEach(cleanup);
const q = (over: Partial<{ isError: boolean; data: unknown; isRefetching: boolean }> = {}) =>
  ({ isError: false, data: undefined, isRefetching: false, refetch: vi.fn(), ...over });

describe("failedLoad (PT-18, #1137)", () => {
  it("is nothing while a query loads, after it loads, or when a refresh fails over loaded data", () => {
    expect(failedLoad(q(), "the reports")).toBeNull();
    expect(failedLoad(q({ data: [] }), "the reports")).toBeNull();
    expect(failedLoad(q({ isError: true, data: [{ id: 1 }] }), "the reports")).toBeNull();
  });

  it("says what couldn't load, and Try again reloads every query that failed", () => {
    const a = q({ isError: true }); const b = q({ data: [] }); const c = q({ isError: true });
    render(<>{failedLoad([a, b, c], "join requests")}</>);
    expect(screen.getByRole("heading", { name: "Couldn't load join requests" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(a.refetch).toHaveBeenCalled();
    expect(c.refetch).toHaveBeenCalled();
    expect(b.refetch).not.toHaveBeenCalled();
  });
});
