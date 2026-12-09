import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CountBadge } from "./CountBadge";

afterEach(cleanup);

describe("CountBadge (E57-S05)", () => {
  it("says nothing until there is something new, then caps at 99+", () => {
    const { container, rerender } = render(<CountBadge count={0} label="0 unread" />);
    expect(container.innerHTML).toBe("");                         // hidden rather than "0" (NX-1)
    rerender(<CountBadge count={7} label="7 unread" />);
    expect(screen.getByRole("img", { name: "7 unread" }).textContent).toBe("7");
    rerender(<CountBadge count={120} label="99+ unread" />);
    expect(screen.getByRole("img", { name: "99+ unread" }).textContent).toBe("99+");
  });

  it("is hidden from screen readers when the control it sits on says the count", () => {
    const { container } = render(<CountBadge count={3} />);
    expect(container.querySelector("[data-slot=count-badge]")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("is duck yellow, never red (red is for problems)", () => {
    const { container } = render(<CountBadge count={3} />);
    const badge = container.querySelector("[data-slot=count-badge]")!;
    expect(badge.className).toContain("bg-duck");
    expect(badge.className).not.toMatch(/destructive|\bred-/);
  });
});
