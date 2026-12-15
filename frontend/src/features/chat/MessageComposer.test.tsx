import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(cleanup);
import { MessageComposer } from "./MessageComposer";
// eslint-disable-next-line no-restricted-imports -- the upload itself is mocked, below the media feature's public API
import { uploadMedia } from "@/features/media/uploadMedia";

vi.mock("@/features/media/uploadMedia", async (original) => ({ ...(await original<typeof import("@/features/media/uploadMedia")>()), uploadMedia: vi.fn() }));

describe("Enter while an input method is composing", () => {
  it("does not send a half-typed word", () => {
    const onSend = vi.fn();
    render(<MessageComposer onSend={onSend} />);
    const box = screen.getByRole("textbox", { name: "Write a message" });
    fireEvent.change(box, { target: { value: "ni" } });
    fireEvent.keyDown(box, { key: "Enter", isComposing: true });   // confirming 你 in a Chinese IME
    expect(onSend).not.toHaveBeenCalled();
  });

  it("still sends on a plain Enter", () => {
    const onSend = vi.fn();
    render(<MessageComposer onSend={onSend} />);
    const box = screen.getByRole("textbox", { name: "Write a message" });
    fireEvent.change(box, { target: { value: "hello" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("hello", []);
  });
});

describe("a file that didn't upload (#963)", () => {
  it("keeps Send pressable, says so, and goes to that file's Try again, even with a right-to-left name", async () => {
    vi.mocked(uploadMedia).mockRejectedValue(new Error("Upload failed (500)"));
    const onSend = vi.fn();
    render(<MessageComposer onSend={onSend} attachments />);
    fireEvent.change(screen.getByLabelText("Choose files"), { target: { files: [new File(["x"], "صورة.png", { type: "image/png" })] } });
    const retry = await screen.findByRole("button", { name: /^Try again: / });
    const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send" });
    await vi.waitFor(() => expect(send.disabled).toBe(false));   // the failed upload leaves Send pressable (#963)
    fireEvent.click(send);
    expect(await screen.findByText("1 file didn't upload. Try again or remove it.")).toBeTruthy();
    await vi.waitFor(() => expect(document.activeElement).toBe(retry));
    expect(onSend).not.toHaveBeenCalled();
  });
});
