import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { toast } from "sonner";
import type { Goal } from "./api";
import { EndDateEditor } from "./EndDateEditor";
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

describe("New goal form (OJ-2, #1392; GO-2, #1375)", () => {
  it("has visible labels, and says what's missing under its field instead of a disabled Start goal", () => {
    wrap(<NewGoalForm clubId="c1" onDone={() => {}} />);
    expect(screen.getByLabelText("Title")).toBeTruthy();
    expect(screen.getByLabelText("Description")).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "Kind" })).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "Progress" })).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "When it ends" })).toBeTruthy();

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

  it("the 30-day template picks After 30 days and sends the length", async () => {
    vi.mocked(api.POST).mockResolvedValue({ data: {} } as never);
    wrap(<NewGoalForm clubId="c1" onDone={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "30-day challenge" }));
    expect(screen.getByRole("radio", { name: "After 30 days" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Start goal" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/clubs/{clubId}/goals",
      expect.objectContaining({ body: expect.objectContaining({ kind: "CHALLENGE", lengthDays: 30 }) })));
  });

  it("puts the server's end-date refusal under the field", async () => {
    vi.mocked(api.POST).mockRejectedValue(new ApiError(400, { status: 400, code: "GOAL_END_DATE", detail: "Pick an end date from today on." }));
    wrap(<NewGoalForm clubId="c1" onDone={() => {}} />);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Dune" } });
    fireEvent.change(screen.getByLabelText("Milestone 1"), { target: { value: "Part one" } });
    fireEvent.click(screen.getByRole("radio", { name: "On a date" }));
    fireEvent.change(screen.getByLabelText("End date"), { target: { value: "2099-01-15" } });
    expect(screen.getByText("It ends at the end of that day. Nobody can check in after it.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start goal" }));
    expect(await screen.findByText("Pick an end date from today on.")).toBeTruthy();
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe("Changing a running goal's end (GO-2, #1375)", () => {
  const robot: Goal = { id: "g1", title: "Robot 30", endsOn: "2099-01-15" };

  it("asks first only when the goal would end sooner", async () => {
    vi.mocked(api.PATCH).mockResolvedValue({ data: robot } as never);
    wrap(<EndDateEditor goal={robot} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText("End date"), { target: { value: "2099-01-08" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("End Robot 30 on Thu 8 Jan 2099 instead of Thu 15 Jan 2099?");
    expect(api.PATCH).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Change end date" }));
    await waitFor(() => expect(api.PATCH).toHaveBeenCalledWith("/api/goals/{goalId}",
      { params: { path: { goalId: "g1" } }, body: { endsOn: "2099-01-08" } }));
    cleanup();

    wrap(<EndDateEditor goal={robot} onClose={() => {}} />);
    fireEvent.click(screen.getByRole("radio", { name: "No end date" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.PATCH).toHaveBeenLastCalledWith("/api/goals/{goalId}",
      { params: { path: { goalId: "g1" } }, body: { endsOn: null } }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks too when a goal with no end gets one (GF-1)", async () => {
    vi.mocked(api.PATCH).mockResolvedValue({ data: robot } as never);
    wrap(<EndDateEditor goal={{ ...robot, endsOn: null }} onClose={() => {}} />);
    fireEvent.click(screen.getByRole("radio", { name: "On a date" }));
    fireEvent.change(screen.getByLabelText("End date"), { target: { value: "2099-01-08" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("dialog")).textContent).toContain("End Robot 30 on Thu 8 Jan 2099?");
    expect(api.PATCH).not.toHaveBeenCalled();
  });
});
