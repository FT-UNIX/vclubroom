import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CustomEmojiContext, type CustomEmojiSet } from "@/shared/ui/customEmoji";
import { MessageComposer } from "./MessageComposer";

vi.mock("@/features/media", () => ({ MediaPicker: () => null, useChatAttachments: () => ({ button: null, tray: null, clear: () => {} }) }));

const item = (name: string) => ({ id: name, name, url: `https://files.example/${name}.png` });
const set: CustomEmojiSet = { key: "c1", label: "Chess Club", items: ["knight", "king_crown", "parrot", "night_owl"].map(item) };

afterEach(cleanup);

describe("emoji autocomplete (E39-S03)", () => {
  it("suggests the place's emoji after : and two letters, picks with Enter without sending, and closes with Esc", async () => {
    const onSend = vi.fn();
    render(<CustomEmojiContext value={set}><MessageComposer onSend={onSend} /></CustomEmojiContext>);
    const box = screen.getByRole("combobox", { name: "Write a message" }) as HTMLTextAreaElement;
    box.focus();
    fireEvent.change(box, { target: { value: "gg :k", selectionStart: 5 } });
    expect(screen.queryByRole("listbox", { name: "Emoji" })).toBeNull();                       // one letter: not yet
    fireEvent.change(box, { target: { value: "gg :ni", selectionStart: 6 } });
    const list = await screen.findByRole("listbox", { name: "Emoji" });
    expect(within(list).getAllByRole("option").map((o) => o.textContent)).toEqual([":night_owl:", ":knight:"]);   // starts-with first
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    await waitFor(() => expect(box.value).toBe("gg :knight: "));
    fireEvent.change(box, { target: { value: "gg :knight: :pa", selectionStart: 15 } });
    expect(await screen.findByRole("listbox", { name: "Emoji" })).toBeTruthy();
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: "Emoji" })).toBeNull();
    fireEvent.keyDown(box, { key: "Enter" });                                                   // closed: Enter sends
    expect(onSend).toHaveBeenCalledWith("gg :knight: :pa", []);
  });

  it("is a plain field where the place has no emoji", () => {
    render(<MessageComposer onSend={vi.fn()} />);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Write a message" })).toBeTruthy();
  });
});
