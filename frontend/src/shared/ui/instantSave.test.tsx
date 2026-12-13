import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingSwitch } from "./instantSave";

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("SettingSwitch (SM-2, #1211)", () => {
  it("is named by its label, and says Saved. once the server answers", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<SettingSwitch label="Show when I'm typing" help="Never while you're Invisible." checked save={save} />);
    fireEvent.click(screen.getByRole("switch", { name: "Show when I'm typing" }));
    expect(save).toHaveBeenCalledWith(false);
    expect((await screen.findByRole("status")).textContent).toBe("Saved.");
  });

  it("names the setting and offers Try again when saving fails, trying the same change again (F373-1)", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue(undefined);
    render(<SettingSwitch label="Show my badges on my profile" checked={false} save={save} />);
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't save “Show my badges on my profile”.", expect.objectContaining({ action: expect.objectContaining({ label: "Try again" }) })));
    const retry = vi.mocked(toast.error).mock.calls[0]![1] as unknown as { action: { onClick: () => void } };
    retry.action.onClick();
    await waitFor(() => expect(save).toHaveBeenLastCalledWith(true));
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("stays focusable while it saves, and ignores presses until the server answers (F373-2)", async () => {
    let done: () => void = () => {};
    const save = vi.fn(() => new Promise<void>((resolve) => { done = resolve; }));
    render(<SettingSwitch label="Show when I'm typing" checked save={save} />);
    const toggle = screen.getByRole("switch");
    toggle.focus();
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-disabled")).toBe("true"));
    expect(toggle.hasAttribute("disabled")).toBe(false);
    expect(document.activeElement).toBe(toggle);
    fireEvent.click(toggle);
    expect(save).toHaveBeenCalledTimes(1);
    done();
    expect((await screen.findByRole("status")).textContent).toBe("Saved.");
  });
});

