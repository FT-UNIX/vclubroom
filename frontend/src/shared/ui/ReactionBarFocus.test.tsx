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

  /** A bar whose counts come back from the server after `delay` ms, as on Community. */
  function ServerBar({ delay = 0, start = { "🎉": 1 }, startMine = [], addButton = true }:
    { delay?: number; start?: Record<string, number>; startMine?: string[]; addButton?: boolean }) {
    const [counts, setCounts] = useState<Record<string, number>>(start);
    const [mine, setMine] = useState<string[]>(startMine);
    return <ReactionBar counts={counts} mine={mine} addButton={addButton} onToggle={(emoji, on) => setTimeout(() => {
      setCounts((c) => ({ ...c, [emoji]: (c[emoji] ?? 0) + (on ? 1 : -1) }));
      setMine((m) => (on ? [...m, emoji] : m.filter((e) => e !== emoji)));
    }, delay)} />;
  }
  async function pickFirstQuick() {
    const add = screen.getByRole("button", { name: "Add a reaction" });
    add.focus();
    fireEvent.click(add);
    const picker = await screen.findByRole("dialog", { name: "Pick a reaction" });
    await waitFor(() => expect(picker.contains(document.activeElement)).toBe(true));
    const picked = document.activeElement as HTMLElement;
    const emoji = picked.getAttribute("aria-label")?.replace(/^React with /, "") ?? "";
    fireEvent.click(picked);
    return { add, emoji };
  }
  const focusedEmoji = () => (document.activeElement as HTMLElement | null)?.dataset.emoji;

  it("a chip that arrives after the pick (the server's count, ~100 ms) still takes focus from Add (68-1)", async () => {
    render(<ServerBar delay={150} />);
    const { add, emoji } = await pickFirstQuick();
    await waitFor(() => expect(document.activeElement).toBe(add));            // waiting on Add while the chip isn't there
    await waitFor(() => expect(focusedEmoji()).toBe(emoji));
  });

  it("a pending pick lapses when focus moves on first: the late chip doesn't pull it back (68-1)", async () => {
    render(<><ServerBar delay={300} /><button type="button">Elsewhere</button></>);
    const { add, emoji } = await pickFirstQuick();
    await waitFor(() => expect(document.activeElement).toBe(add));
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    elsewhere.focus();
    await waitFor(() => expect(document.querySelector(`[data-emoji="${emoji}"]`)).toBeTruthy());
    await new Promise((done) => setTimeout(done, 50));
    expect(document.activeElement).toBe(elsewhere);
  });

  it("the focused chip leaving (its own Enter takes it to 0) hands focus to Add a reaction, not the page (68-2)", async () => {
    render(<ServerBar delay={20} start={{ "🎉": 1, "👍": 2 }} startMine={["🎉"]} />);
    const chip = screen.getByRole("button", { name: "🎉 1" });
    chip.focus();
    fireEvent.click(chip);                                                     // Enter on it: mine goes, the count is 0
    await waitFor(() => expect(screen.queryByRole("button", { name: "🎉 1" })).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add a reaction" }));
  });

  it("in a chat (no Add), the next chip, else the one before, else the message's React button (68-2)", async () => {
    render(
      <ul><li>
        <div role="toolbar" aria-label="Message actions"><button type="button" aria-label="React">r</button></div>
        <ServerBar delay={20} addButton={false} start={{ "🎉": 1, "👍": 1, "😮": 1 }} startMine={["🎉", "👍", "😮"]} />
      </li></ul>,
    );
    const press = async (name: string) => {
      const chip = screen.getByRole("button", { name });
      chip.focus();
      fireEvent.click(chip);
      await waitFor(() => expect(screen.queryByRole("button", { name })).toBeNull());
    };
    await press("👍 1");
    expect(focusedEmoji()).toBe("😮");                                         // the next
    await press("😮 1");
    expect(focusedEmoji()).toBe("🎉");                                         // none after: the one before
    await press("🎉 1");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "React" }));   // none left
  });
});
