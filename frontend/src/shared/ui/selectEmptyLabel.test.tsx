import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ChoiceSelect } from "./select";
import { choose } from "./selectTesting";

afterEach(cleanup);

const ACTIONS = [{ value: "", label: "Every action" }, { value: "CLUB_ARCHIVED", label: "Club archived" }] as const;

describe("a select's empty choice has its label (#1802)", () => {
  it("shows the empty choice's label before it's used, and after", async () => {
    let value: "" | "CLUB_ARCHIVED" = "";
    const { rerender } = render(<ChoiceSelect aria-label="Action" value={value} onValueChange={(next) => { value = next; }} options={ACTIONS} />);
    const trigger = screen.getByRole("combobox", { name: "Action" });
    expect(trigger.textContent).toContain("Every action");                 // the light trigger, before any use
    await choose(trigger, "Club archived");
    rerender(<ChoiceSelect aria-label="Action" value={value} onValueChange={(next) => { value = next; }} options={ACTIONS} />);
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Action" }).textContent).toContain("Club archived"));
    rerender(<ChoiceSelect aria-label="Action" value="" onValueChange={() => {}} options={ACTIONS} />);
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Action" }).textContent).toContain("Every action"));   // the real one too
  });
});
