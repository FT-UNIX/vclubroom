import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { playAnimatedEmoji, setPlayAnimatedEmoji } from "@/shared/lib/playAnimatedEmoji";
import { CustomEmojiContext, type CustomEmojiSet, EmojiText } from "./customEmoji";
import { ReactionBar } from "./ReactionBar";

const parrot = { id: "e1", name: "parrot", url: "https://files.example/p.gif", posterUrl: "https://files.example/p.png", animated: true };
const set: CustomEmojiSet = { key: "club-1", label: "Chess Club", items: [parrot], report: () => <button type="button">Report</button> };
const inSet = (ui: React.ReactNode) => render(<CustomEmojiContext value={set}>{ui}</CustomEmojiContext>);

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

describe("custom emoji (E39-S02)", () => {
  it("draws the place's :name: as the image with a card to report it, and leaves unknown names as text", () => {
    inSet(<p><EmojiText>{"hi :parrot: and :gone_one:"}</EmojiText></p>);
    expect(screen.getByText(/and :gone_one:/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: ":parrot:" }));
    const card = screen.getByRole("dialog", { name: ":parrot:" });
    expect(within(card).getByText("From Chess Club")).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Report" })).toBeTruthy();
  });

  it("shows animated emoji still when animation is off, playing on hover; the default follows reduced motion", () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
    expect(playAnimatedEmoji()).toBe(false);                                                  // reduced motion: off by default
    inSet(<EmojiText>{":parrot:"}</EmojiText>);
    const img = screen.getByRole("img", { name: ":parrot:" });
    expect(img.getAttribute("src")).toBe("https://files.example/p.png");
    fireEvent.mouseEnter(img);
    expect(img.getAttribute("src")).toBe("https://files.example/p.gif");
    setPlayAnimatedEmoji(true);                                                               // their choice wins
    expect(playAnimatedEmoji()).toBe(true);
  });

  it("offers the place's tab first in the picker, with search and recently used, and shows custom counts", async () => {
    const onToggle = vi.fn();
    inSet(<ReactionBar counts={{ ":parrot:": 2, ":removed:": 1 }} mine={[]} onToggle={onToggle} />);
    expect(screen.getByRole("button", { name: ":parrot: 2" }).querySelector("img")).toBeTruthy();
    expect(screen.getByRole("button", { name: ":removed: 1" }).textContent).toContain(":removed:");   // a removed one: its name
    fireEvent.click(screen.getByRole("button", { name: "Add a reaction" }));
    await screen.findByRole("dialog", { name: "Pick a reaction" });   // the picker loads on first open (size budget)
    expect(screen.getByRole("tab", { name: "Chess Club" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search Chess Club emoji" }), { target: { value: "zzz" } });
    expect(screen.getByText("No emoji called that.")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search Chess Club emoji" }), { target: { value: ":par" } });
    fireEvent.click(screen.getByRole("button", { name: "React with :parrot:" }));
    expect(onToggle).toHaveBeenCalledWith(":parrot:", true);
    fireEvent.click(screen.getByRole("button", { name: "Add a reaction" }));
    expect(screen.getByText("Recently used")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Standard" }));
    expect(screen.getByRole("button", { name: "React with 👍" })).toBeTruthy();
  });

  it("reacts with a digits-only emoji as its plain token, never isolated (PT-8, #1233 review)", async () => {
    const hundred = { id: "e2", name: "100", url: "https://files.example/100.png" };
    const onToggle = vi.fn();
    render(<CustomEmojiContext value={{ ...set, items: [hundred] }}><ReactionBar counts={{}} mine={[]} onToggle={onToggle} /></CustomEmojiContext>);
    fireEvent.click(screen.getByRole("button", { name: "Add a reaction" }));
    await screen.findByRole("dialog", { name: "Pick a reaction" });   // the picker loads on first open (size budget)
    fireEvent.click(screen.getByRole("button", { name: "React with :100:" }));
    expect(onToggle).toHaveBeenCalledWith(":100:", true);
  });
});
