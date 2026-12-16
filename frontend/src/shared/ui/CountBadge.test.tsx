import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BadgeSlot, CountBadge } from "./CountBadge";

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

  it("caps at 9+ below md where it's given a phone cap, and keeps 99+ wider (UXM-126, #1809)", () => {
    render(<CountBadge count={87} phoneMax={9} label="87 unread" />);
    const badge = screen.getByRole("img", { name: "87 unread" });
    expect(badge.querySelector(".md\\:hidden")?.textContent).toBe("9+");
    expect(badge.querySelector(".max-md\\:hidden")?.textContent).toBe("87");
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

  it("fades in when it appears, but not when it replaces one already shown (E43-S13), and the choice holds", () => {
    const { container } = render(<CountBadge count={2} />);
    expect(container.querySelector("[data-slot=count-badge]")!.className).toContain("fade-in");
    cleanup();
    const swapped = render(<CountBadge count={2} appear={false} />);
    expect(swapped.container.querySelector("[data-slot=count-badge]")!.className).not.toContain("fade-in");
    swapped.rerender(<CountBadge count={3} appear />);            // a re-render never starts the fade on a badge on screen
    expect(swapped.container.querySelector("[data-slot=count-badge]")!.className).not.toContain("fade-in");
  });

  it("keeps its place in a row from the start, so a count that arrives moves nothing (NX-1, #717)", () => {
    const { container, rerender } = render(<p>Messages<BadgeSlot><CountBadge count={0} /></BadgeSlot></p>);
    const slot = container.querySelector("[data-slot=badge-slot]")!;
    expect(slot.className).toContain("w-5");
    expect(slot.innerHTML).toBe("");
    rerender(<p>Messages<BadgeSlot><CountBadge count={3} /></BadgeSlot></p>);
    expect(container.querySelector("[data-slot=badge-slot]")).toBe(slot);
    expect(slot.textContent).toBe("3");
  });
});
