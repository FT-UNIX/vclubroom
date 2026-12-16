import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommonQuestions } from "./CommonQuestions";

const window14 = vi.hoisted(() => ({ on: false }));
vi.mock("@/features/platform", () => ({ useJustAfterTheSwitch: () => window14.on, shippedKeys: [] }));

afterEach(() => { cleanup(); window14.on = false; });

describe("Help's questions after the switch (SW-7, #1611 SWW-5)", () => {
  it("asks why people had to log in again first, closed, only in the 14 days after", () => {
    window14.on = true;
    render(<CommonQuestions />);
    const first = screen.getAllByRole("button")[0]!;
    expect(first.textContent).toBe("Why did I have to log in again?");
    expect(first.getAttribute("aria-expanded")).toBe("false");
    cleanup();
    window14.on = false;
    render(<CommonQuestions />);
    expect(screen.queryByRole("button", { name: "Why did I have to log in again?" })).toBeNull();
  });
});
