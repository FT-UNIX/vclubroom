import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMPOSER_FIELD, ComposerFrame, insertAtCaret, messageKeys } from "./Composer";

function Box({ onSend, waiting = false }: { onSend: (text: string) => void; waiting?: boolean }) {
  const [text, setText] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const send = () => { if (text.trim()) { onSend(text); setText(""); } };
  return (
    <ComposerFrame onSubmit={send} ready={!!text.trim() && !waiting} waiting={waiting} attach={<button type="button">Attach</button>}
                   onEmoji={(e) => insertAtCaret(field.current, text, e, setText)}>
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

  it("says Send waits for uploads", () => {
    render(<Box onSend={() => {}} waiting />);
    expect(screen.getByRole("button", { name: "Send" }).getAttribute("aria-describedby")).toBe("composer-waiting");
    expect(screen.getByText("Waiting for uploads")).toBeTruthy();
  });

  it("puts a picked emoji at the caret", () => {
    render(<Box onSend={() => {}} />);
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "works ok" } });
    box.setSelectionRange(5, 5);
    fireEvent.click(screen.getByRole("button", { name: "Add an emoji" }));
    fireEvent.click(screen.getByRole("button", { name: "React with 👍" }));
    expect(box.value).toBe("works👍 ok");
  });
});
