import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { NewGoalForm } from "./NewGoalForm";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

function wrap(node: React.ReactNode) {
  render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("New goal form (OJ-2, #1392)", () => {
  it("has visible labels, and says what's missing under its field instead of a disabled Start goal", () => {
    wrap(<NewGoalForm clubId="c1" onDone={() => {}} />);
    expect(screen.getByLabelText("Title")).toBeTruthy();
    expect(screen.getByLabelText("Description (optional)")).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "Kind" })).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "Progress" })).toBeTruthy();
    expect(screen.queryByRole("radiogroup", { name: "When it ends" })).toBeNull();      // end dates are #1375 (1.5.3)

    const start = screen.getByRole("button", { name: "Start goal" });
    expect(start.hasAttribute("disabled")).toBe(false);
    fireEvent.click(start);
    expect(screen.getByText("Give it a title.")).toBeTruthy();
    expect(screen.getByText("Add at least one milestone.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Title"));
    expect(api.POST).not.toHaveBeenCalled();
  });

  it("moves focus to an added item, and after a removal to the next item, else the previous, else Add (AX-2)", async () => {
    wrap(<NewGoalForm clubId="c1" onDone={() => {}} />);
    const add = screen.getByRole("button", { name: "Add a milestone" });
    fireEvent.click(add);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Milestone 2")));
    fireEvent.click(add);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Milestone 3")));

    fireEvent.click(screen.getByRole("button", { name: "Remove milestone 2" }));      // the next one, now number 2
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Milestone 2")));
    fireEvent.click(screen.getByRole("button", { name: "Remove milestone 2" }));      // the last: the previous one
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Milestone 1")));
  });

});
