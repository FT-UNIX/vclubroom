import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReactionPicker } from "./ReactionPicker";

afterEach(cleanup);

describe("the reaction picker from a message's React button (FV-4, #1741)", () => {
  it("takes focus, moves with the arrow keys, picks with Enter and gives focus back on Escape", () => {
    const button = createRef<HTMLButtonElement>();
    const onPick = vi.fn();
    const onClose = vi.fn((how: string) => { if (how === "escape") button.current?.focus(); });
    render(<><button ref={button} type="button">React</button>
      <ReactionPicker autoFocus float={button} anchor={button} onPick={onPick} onClose={onClose} /></>);
    const picks = screen.getAllByRole("button", { name: /^React with / });
    expect(document.activeElement).toBe(picks[0]);
    expect(picks.filter((b) => b.tabIndex === 0)).toHaveLength(1);                  // one Tab stop
    fireEvent.keyDown(picks[0]!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(picks[1]);
    fireEvent.keyDown(picks[1]!, { key: "End" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More…" }));
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement).toBe(picks[0]);
    fireEvent.keyDown(picks[0]!, { key: "ArrowLeft" });                              // round to the end
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More…" }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    fireEvent.click(document.activeElement!);                                        // Enter on a button
    expect(onPick).toHaveBeenCalledWith(picks[0]!.textContent, false);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledWith("escape");
    expect(document.activeElement).toBe(button.current);
  });
});
