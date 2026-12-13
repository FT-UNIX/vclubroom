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

  it("offers Retry when saving fails, and tries the same change again", async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue(undefined);
    render(<SettingSwitch label="Show my badges on my profile" checked={false} save={save} />);
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't save.", expect.objectContaining({ action: expect.objectContaining({ label: "Try again" }) })));
    const retry = vi.mocked(toast.error).mock.calls[0]![1] as unknown as { action: { onClick: () => void } };
    retry.action.onClick();
    await waitFor(() => expect(save).toHaveBeenLastCalledWith(true));
    expect(save).toHaveBeenCalledTimes(2);
  });
});
