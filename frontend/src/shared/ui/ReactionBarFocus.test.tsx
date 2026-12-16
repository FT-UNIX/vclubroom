import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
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

  it("after a pick by keyboard, focus goes to that reaction's chip (1868-1)", async () => {
    function Bar() {
      const [counts, setCounts] = useState<Record<string, number>>({ "🎉": 1 });
      const [mine, setMine] = useState<string[]>([]);
      return <ReactionBar counts={counts} mine={mine} onToggle={(emoji, on) => {
        setCounts((c) => ({ ...c, [emoji]: (c[emoji] ?? 0) + (on ? 1 : -1) }));
        setMine((m) => (on ? [...m, emoji] : m.filter((e) => e !== emoji)));
      }} />;
    }
    render(<Bar />);
    const add = screen.getByRole("button", { name: "Add a reaction" });
    add.focus();
    fireEvent.click(add);
    const picker = await screen.findByRole("dialog", { name: "Pick a reaction" });
    await waitFor(() => expect(picker.contains(document.activeElement)).toBe(true));
    const picked = document.activeElement as HTMLElement;                   // the first quick pick, reached by keyboard
    const emoji = picked.getAttribute("aria-label")?.replace(/^React with /, "") ?? "";
    fireEvent.click(picked);                                                  // Enter on it
    await waitFor(() => expect((document.activeElement as HTMLElement | null)?.dataset.emoji).toBe(emoji));
    expect(document.activeElement).not.toBe(document.body);
  });
});
