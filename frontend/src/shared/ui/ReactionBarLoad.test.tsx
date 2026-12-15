import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetAppUpdate } from "@/shared/lib/appUpdate";
import { ReactionBar, setPickerImportForTests } from "./ReactionBar";

const Picker = () => <div role="dialog" aria-label="Pick a reaction">the picker</div>;

afterEach(() => {
  cleanup();
  act(resetAppUpdate);
  vi.unstubAllGlobals();
});

describe("a reaction picker whose code doesn't load (EP spec)", () => {
  it("stays open and says so inside it, with Try again, which loads it", async () => {
    setPickerImportForTests(vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue({ ReactionPicker: Picker }));
    render(<ReactionBar counts={{}} mine={[]} onToggle={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a reaction" }));
    const box = await screen.findByRole("dialog", { name: "Pick a reaction" });
    expect((await screen.findByRole("alert")).textContent).toBe("Emoji couldn't load. Check your connection.");
    expect(box.contains(screen.getByRole("button", { name: "Try again" }))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("the picker")).toBeTruthy();
  });

  it("says they're offline in the same spot, not as an alert", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    setPickerImportForTests(() => Promise.reject(new TypeError("Failed to fetch")));
    render(<ReactionBar counts={{}} mine={[]} onToggle={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a reaction" }));
    const line = await screen.findByText("You're offline. Try again when you're back.");
    expect(line.closest("[role=alert]")).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("closes on Escape and on a press elsewhere, like the picker", async () => {
    setPickerImportForTests(() => Promise.reject(new TypeError("Failed to fetch")));
    render(<ReactionBar counts={{}} mine={[]} onToggle={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a reaction" }));
    fireEvent.keyDown(await screen.findByRole("dialog", { name: "Pick a reaction" }), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add a reaction" }));
    await screen.findByRole("dialog", { name: "Pick a reaction" });
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
