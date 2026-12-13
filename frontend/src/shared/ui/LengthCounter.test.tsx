import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { isTooLong, LengthCounter, tooLongLine } from "./LengthCounter";

afterEach(cleanup);

describe("LengthCounter (FM-1, #1355)", () => {
  it("stays quiet below 90 %, counts near the limit, and says how far over in red", () => {
    const { rerender, container } = render(<LengthCounter id="c" value={"a".repeat(80)} max={100} />);
    expect(container.textContent).toBe("");
    rerender(<LengthCounter id="c" value={"a".repeat(95)} max={100} />);
    expect(screen.getByText("95 / 100")).toBeTruthy();
    rerender(<LengthCounter id="c" value={"a".repeat(101)} max={100} />);
    expect(screen.getByText("1 character over").className).toContain("text-destructive-ink");
    rerender(<LengthCounter id="c" value={"a".repeat(123)} max={100} />);
    expect(screen.getByText("23 characters over")).toBeTruthy();
  });

  it("counts characters as people do, and words the refusal", () => {
    expect(isTooLong("🦆".repeat(3), 3)).toBe(false);                    // three ducks, though six UTF-16 units
    expect(isTooLong("abcd", 3)).toBe(true);
    expect(tooLongLine(300)).toBe("Use 300 characters or fewer.");
  });
});
