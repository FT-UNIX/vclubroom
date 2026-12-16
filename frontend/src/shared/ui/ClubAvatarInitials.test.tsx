import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ClubAvatar } from "./ClubAvatar";

afterEach(cleanup);

describe("an avatar's initials (#1816)", () => {
  it("are text by default, and decoration (drawn by CSS, no text) where a control's name must not include them", () => {
    const { container, rerender } = render(<ClubAvatar name="Ana Silva" />);
    expect(container.textContent).toBe("AS");
    rerender(<ClubAvatar name="Ana Silva" decorativeInitials />);
    expect(container.textContent).toBe("");                                   // nothing a name could be built from
    expect(container.querySelector("[data-initials]")?.getAttribute("data-initials")).toBe("AS");
  });
});
