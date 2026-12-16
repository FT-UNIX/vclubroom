import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMPOSER_FIELD, ComposerFrame, insertAtCaret, isEmojiShortcut, messageKeys } from "./Composer";

// The full picker, cut down to two emoji: what matters here is what the composer does with a pick.
vi.mock("emoji-picker-react", () => ({
  default: ({ onEmojiClick }: { onEmojiClick: (data: { emoji: string }, event: MouseEvent) => void }) => (
    <div>{["👍", "🎉"].map((emoji) => <button key={emoji} type="button" aria-label={emoji} onClick={(e) => onEmojiClick({ emoji }, e.nativeEvent)}>{emoji}</button>)}</div>
  ),
}));

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

function Box({ onSend, waiting = false }: { onSend: (text: string) => void; waiting?: boolean }) {
  const [text, setText] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const send = () => { if (text.trim()) { onSend(text); setText(""); } };
  return (
    <ComposerFrame onSubmit={send} ready={!!text.trim() && !waiting} waiting={waiting} attach={<button type="button">Attach</button>}
                   onEmoji={(e, o) => insertAtCaret(field.current, text, e, setText, o)}>
      <textarea ref={field} aria-label="Write a message" className={COMPOSER_FIELD} value={text} onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => messageKeys(e, { onEnter: send })} />
    </ComposerFrame>
  );
}

afterEach(cleanup);

describe("the chat composer (E58-S04)", () => {
  it("keeps the paperclip at the left and emoji and Send at the right, all inside one field", () => {
    render(<Box onSend={() => {}} />);
    const names = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(names).toEqual(["Attach", "Add an emoji", "Send"]);
    const send = screen.getByRole("button", { name: "Send" });
    expect(send.closest(".rounded-xl")).toBe(screen.getByRole("textbox").closest(".rounded-xl"));
  });

  it("makes Send primary only when there's something to send; Enter sends, Shift+Enter doesn't", () => {
    const onSend = vi.fn();
    render(<Box onSend={onSend} />);
    const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(send.className).toContain("bg-muted");
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "row 3" } });
    expect(send.disabled).toBe(false);
    expect(send.className).toContain("bg-primary");
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });                 // an input method confirming a character
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("row 3");
  });

  it("on a phone's own keyboard, Return is a new line and only Send sends; a hardware keyboard still sends (MS-5, #1176)", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: coarse)" }) as MediaQueryList);
    const screenHeight = window.screen.height;
    const innerHeight = window.innerHeight;
    try {
      const onSend = vi.fn();
      render(<Box onSend={onSend} />);
      const box = screen.getByRole("textbox");
      fireEvent.change(box, { target: { value: "row 3" } });
      Object.defineProperty(window, "innerHeight", { value: 400, configurable: true });       // the keyboard took the rest
      Object.defineProperty(window.screen, "height", { value: 800, configurable: true });
      expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(true);                             // not prevented: a new line
      expect(onSend).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      expect(onSend).toHaveBeenCalledWith("row 3");

      fireEvent.change(box, { target: { value: "row 4" } });
      Object.defineProperty(window, "innerHeight", { value: 780, configurable: true });       // a tablet with a keyboard case
      fireEvent.keyDown(box, { key: "Enter" });
      expect(onSend).toHaveBeenCalledWith("row 4");
    } finally {
      vi.unstubAllGlobals();
      Object.defineProperty(window, "innerHeight", { value: innerHeight, configurable: true });
      Object.defineProperty(window.screen, "height", { value: screenHeight, configurable: true });
    }
  });

  it("keeps the cursor in the field when Send is pressed while writing (#1176)", () => {
    render(<Box onSend={() => {}} />);
    const box = screen.getByRole("textbox");
    box.focus();
    fireEvent.change(box, { target: { value: "row 3" } });
    const send = screen.getByRole("button", { name: "Send" });
    expect(fireEvent.pointerDown(send)).toBe(false);                         // the press doesn't take focus
    fireEvent.click(send);
    expect(document.activeElement).toBe(box);
  });

  it("puts focus in the field when Send, pressed from the keyboard, goes disabled (A2-28, #1778)", () => {
    render(<Box onSend={() => {}} />);
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "hello" } });
    const send = screen.getByRole("button", { name: "Send" });
    send.focus();
    fireEvent.click(send);
    expect(document.activeElement).toBe(box);
  });

  it("says Send waits for uploads", () => {
    render(<Box onSend={() => {}} waiting />);
    expect(screen.getByRole("button", { name: "Send" }).getAttribute("aria-describedby")).toBe("composer-waiting");
    expect(screen.getByText("Waiting for uploads")).toBeTruthy();
  });

  it("opens the full picker above the whole composer, and puts a pick at the caret (design review)", async () => {
    render(<Box onSend={() => {}} />);
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "works ok" } });
    box.setSelectionRange(5, 5);
    fireEvent.click(screen.getByRole("button", { name: "Add an emoji" }));
    const picker = screen.getByRole("dialog", { name: "Pick an emoji" });
    expect(screen.queryByRole("button", { name: /^React with/ })).toBeNull();          // not the reaction strip
    expect(picker.parentElement?.closest(".rounded-xl.border")).toBeNull();                              // outside the field: covers no thumbnails or text
    fireEvent.click(await screen.findByRole("button", { name: "👍" }));
    expect(box.value).toBe("works👍 ok");
    expect(screen.queryByRole("dialog", { name: "Pick an emoji" })).toBeNull();
  });

  it("stays open while Shift is held, each emoji after the last", async () => {
    render(<Box onSend={() => {}} />);
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.click(screen.getByRole("button", { name: "Add an emoji" }));
    fireEvent.click(await screen.findByRole("button", { name: "👍" }), { shiftKey: true });
    await act(frame);
    fireEvent.click(screen.getByRole("button", { name: "🎉" }), { shiftKey: true });
    await act(frame);
    expect(box.value).toBe("👍🎉");
    expect(screen.getByRole("dialog", { name: "Pick an emoji" })).toBeTruthy();
  });

  it("opens on Ctrl+E, and Esc goes back to the text", async () => {
    render(<Box onSend={() => {}} />);
    const box = screen.getByRole("textbox");
    box.focus();
    fireEvent.keyDown(box, { key: "e", ctrlKey: true });
    expect(screen.getByRole("dialog", { name: "Pick an emoji" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Pick an emoji" })).toBeNull();
    expect(document.activeElement).toBe(box);
  });

  it("is a bottom sheet on a phone", async () => {
    const matchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query === "(pointer: coarse)", media: query, addEventListener() {}, removeEventListener() {} })) as never;
    try {
      render(<Box onSend={() => {}} />);
      fireEvent.click(screen.getByRole("button", { name: "Add an emoji" }));
      const sheet = await screen.findByRole("dialog", { name: "Pick an emoji" });
      expect(sheet.hasAttribute("data-emoji-sheet")).toBe(true);
      fireEvent.click(await screen.findByRole("button", { name: "🎉" }));
      expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("🎉");
    } finally {
      window.matchMedia = matchMedia;
    }
  });

  it("is the sheet too where the popover wouldn't fit above the button (TL-10, #1089)", async () => {
    render(<Box onSend={() => {}} />);
    const button = screen.getByRole("button", { name: "Add an emoji" });
    button.getBoundingClientRect = () => ({ top: 200, bottom: 236, height: 36, left: 0, right: 36, width: 36, x: 0, y: 200, toJSON() {} });
    fireEvent.click(button);
    const sheet = await screen.findByRole("dialog", { name: "Pick an emoji" });
    expect(sheet.hasAttribute("data-emoji-sheet")).toBe(true);
  });
});

describe("the emoji shortcut (R7F-10)", () => {
  const key = (mods: { ctrlKey?: boolean; metaKey?: boolean }) => ({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, key: "e", ...mods });

  it("is ⌘E on Apple devices, where Ctrl+E stays end of line", () => {
    expect(isEmojiShortcut(key({ metaKey: true }), true)).toBe(true);
    expect(isEmojiShortcut(key({ ctrlKey: true }), true)).toBe(false);
  });

  it("is Ctrl+E elsewhere", () => {
    expect(isEmojiShortcut(key({ ctrlKey: true }), false)).toBe(true);
    expect(isEmojiShortcut(key({ metaKey: true }), false)).toBe(false);
  });
});
