import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CharacterCount, overLimitError, textLength } from "./CharacterCount";

afterEach(cleanup);

describe("PT-31 counter", () => {
  it("shows nothing until 80% of the limit, then what's left, then what's over", () => {
    const { rerender } = render(<CharacterCount id="c" length={399} limit={500} />);
    expect(screen.queryByText(/characters/)).toBeNull();
    rerender(<CharacterCount id="c" length={458} limit={500} />);
    expect(screen.getByText("42 characters left")).toBeTruthy();
    rerender(<CharacterCount id="c" length={523} limit={500} />);
    expect(screen.getAllByText("23 characters over")).toHaveLength(2);       // shown, and said once on going over
  });

  it("says one in the singular, left and over (F384-5)", () => {
    const { rerender } = render(<CharacterCount id="c" length={499} limit={500} />);
    expect(screen.getByText("1 character left")).toBeTruthy();
    rerender(<CharacterCount id="c" length={501} limit={500} />);
    expect(screen.getAllByText("1 character over")).toHaveLength(2);         // shown, and said
  });

  it("speaks only at 20 left, at 0 and on going over", () => {
    const { rerender } = render(<CharacterCount id="c" length={470} limit={500} />);
    const spoken = screen.getByRole("status");
    expect(spoken.textContent).toBe("");
    act(() => rerender(<CharacterCount id="c" length={481} limit={500} />));
    expect(spoken.textContent).toBe("19 characters left");
    act(() => rerender(<CharacterCount id="c" length={485} limit={500} />));
    expect(spoken.textContent).toBe("19 characters left");                    // not on every keystroke
    act(() => rerender(<CharacterCount id="c" length={500} limit={500} />));
    expect(spoken.textContent).toBe("0 characters left");
  });

  it("words the field error with a thousands separator", () => {
    expect(overLimitError(5023, 5000)).toBe("Use 5,000 characters or fewer. You're 23 over.");
    expect(overLimitError(500, 500)).toBeNull();
  });

  it("isn't re-read on each keystroke past the limit (F384-3)", () => {
    const { rerender } = render(<CharacterCount id="c" length={490} limit={500} />);
    rerender(<CharacterCount id="c" length={501} limit={500} />);
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("1 character over");
    const node = status.firstChild;
    rerender(<CharacterCount id="c" length={505} limit={500} />);
    rerender(<CharacterCount id="c" length={523} limit={500} />);
    expect(status.textContent).toBe("1 character over");                    // the visible counter moves on; the live region doesn't
    expect(status.firstChild).toBe(node);
  });

  it("counts as strictly as the strictest server, so nothing it allows is refused (FM-1, #1355)", () => {
    expect(textLength("🦆".repeat(3))).toBe(6);                              // UTF-16 units, as Java counts
    expect(overLimitError(textLength("🦆".repeat(3)), 6)).toBeNull();
    expect(overLimitError(textLength("abcd"), 3)).toBe("Use 3 characters or fewer. You're 1 over.");
  });
});
