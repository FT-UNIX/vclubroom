import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "./copyText";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); document.body.innerHTML = ""; });

function field(value: string) {
  const input = document.createElement("input");
  input.id = "secret"; input.value = value;
  document.body.append(input);
  return input;
}

describe("copyText (#1366, CP-1, CP-2)", () => {
  it("copies and says what was copied", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText }, platform: "Linux x86_64" });
    expect(await copyText("t0k3n", "Token")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("t0k3n");
    expect(toast.success).toHaveBeenCalledWith("Token copied.");
  });

  it("without a clipboard, selects the text and says how to copy it", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: undefined, platform: "Linux x86_64" });
    const input = field("t0k3n");
    expect(await copyText("t0k3n", "Token", { select: "secret" })).toBe(false);
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(5);
    expect(toast).toHaveBeenCalledWith("Press Ctrl+C to copy.");
  });

  it("when the browser refuses, says ⌘C on a Mac", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn().mockRejectedValue(new Error("NotAllowedError")) }, platform: "MacIntel" });
    expect(await copyText("x", "Link")).toBe(false);
    expect(toast).toHaveBeenCalledWith("Press ⌘C to copy.");
    expect(toast.success).not.toHaveBeenCalled();
  });
});
