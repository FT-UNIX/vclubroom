import { describe, expect, it, vi } from "vitest";
import { thenFocusBack } from "./toastFocus";

describe("thenFocusBack (KJ-2, #1378)", () => {
  it("runs the action, then focuses what had focus before the toaster", async () => {
    const composer = document.createElement("textarea");
    const toaster = document.createElement("section");
    toaster.setAttribute("data-sonner-toaster", "");
    const action = document.createElement("button");
    toaster.append(action);
    document.body.append(composer, toaster);
    composer.focus();
    action.focus();                                               // F6, then Tab to the action
    const run = vi.fn();
    thenFocusBack(run)();
    expect(run).toHaveBeenCalled();
    await vi.waitFor(() => expect(document.activeElement).toBe(composer));
    composer.remove(); toaster.remove();
  });
});
