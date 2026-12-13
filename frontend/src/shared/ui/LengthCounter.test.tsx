import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { isTooLong, LengthCounter, tooLongLine } from "./LengthCounter";

afterEach(cleanup);

const shown = (container: HTMLElement) => container.querySelector("#c")?.textContent ?? null;
const live = (container: HTMLElement) => container.querySelector("[aria-live=polite]")?.textContent;

describe("LengthCounter (FM-1, #1355)", () => {
  it("stays quiet below 80 %, says what's left near the limit, and how far over with the alert icon", () => {
    const { rerender, container } = render(<LengthCounter id="c" value={"a".repeat(79)} max={100} />);
    expect(shown(container)).toBeNull();
    rerender(<LengthCounter id="c" value={"a".repeat(80)} max={100} />);
    expect(shown(container)).toBe("20 characters left");
    rerender(<LengthCounter id="c" value={"a".repeat(99)} max={100} />);
    expect(shown(container)).toBe("1 character left");
    rerender(<LengthCounter id="c" value={"a".repeat(101)} max={100} />);
    const over = container.querySelector("#c")!;
    expect(over.textContent).toBe("1 character over");
    expect(over.className).toContain("text-destructive-ink");
    expect(over.querySelector("svg[aria-hidden=true]")).not.toBeNull();
    rerender(<LengthCounter id="c" value={"a".repeat(123)} max={100} />);
    expect(screen.getAllByText("23 characters over")).toHaveLength(1);    // the visible counter; the live region said 1
  });

  it("announces crossing the limit once, not on every keystroke (F1355-2)", () => {
    const { rerender, container } = render(<LengthCounter id="c" value={"a".repeat(95)} max={100} />);
    expect(live(container)).toBe("");
    rerender(<LengthCounter id="c" value={"a".repeat(102)} max={100} />);
    expect(live(container)).toBe("2 characters over");
    rerender(<LengthCounter id="c" value={"a".repeat(110)} max={100} />);
    expect(live(container)).toBe("2 characters over");                    // unchanged: nothing new is read out
    rerender(<LengthCounter id="c" value={"a".repeat(100)} max={100} />);
    expect(live(container)).toBe("");
  });

  it("counts characters as people do, and words the refusal", () => {
    expect(isTooLong("🦆".repeat(3), 3)).toBe(false);                    // three ducks, though six UTF-16 units
    expect(isTooLong("abcd", 3)).toBe(true);
    expect(tooLongLine(300)).toBe("Use 300 characters or fewer.");
  });
});
