import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReactionBar } from "./ReactionBar";

afterEach(() => { cleanup(); localStorage.clear(); });

describe("the reaction picker by keyboard (CE-1, #1868)", () => {
  it("takes focus when it opens, and Esc brings it back to Add a reaction", async () => {
    render(<ReactionBar counts={{ "👍": 1 }} mine={[]} onToggle={vi.fn()} />);
    const add = screen.getByRole("button", { name: "Add a reaction" });
    add.focus();
    fireEvent.click(add);
    const picker = await screen.findByRole("dialog", { name: "Pick a reaction" });   // loads on first open, in a portal
    await waitFor(() => expect(picker.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Pick a reaction" })).toBeNull());
    expect(document.activeElement).toBe(add);
  });
});
