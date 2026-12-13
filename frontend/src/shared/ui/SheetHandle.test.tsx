import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SheetHandle } from "./SheetHandle";

function Sheet({ onClose }: { onClose: () => void }) {
  return <div data-slot="dialog-content" ref={(el) => { if (el) Object.defineProperty(el, "offsetHeight", { value: 400, configurable: true }); }}>
    <SheetHandle onClose={onClose} />
  </div>;
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("SheetHandle (PK-3, #1176)", () => {
  it("closes on a drag down past a third of the sheet, and springs back from a short one", () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const onClose = vi.fn();
    render(<Sheet onClose={onClose} />);
    const handle = screen.getByRole("button", { name: "Close" });
    const sheet = handle.parentElement!;
    fireEvent.pointerDown(handle, { button: 0, clientY: 100 });
    fireEvent.pointerMove(handle, { clientY: 140 });
    expect(sheet.style.transform).toBe("translateY(40px)");
    now = 1000;
    fireEvent.pointerUp(handle, { clientY: 140 });                           // slow and short
    expect(onClose).not.toHaveBeenCalled();
    expect(sheet.style.transform).toBe("");

    fireEvent.pointerDown(handle, { button: 0, clientY: 100 });
    fireEvent.pointerMove(handle, { clientY: 260 });
    now = 3000;
    fireEvent.pointerUp(handle, { clientY: 260 });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("is a Close button for keyboards, and a drag's click isn't a tap", () => {
    const onClose = vi.fn();
    render(<Sheet onClose={onClose} />);
    const handle = screen.getByRole("button", { name: "Close" });
    fireEvent.pointerDown(handle, { button: 0, clientY: 100 });
    fireEvent.pointerMove(handle, { clientY: 120 });
    fireEvent.pointerUp(handle, { clientY: 120, timeStamp: 100000 });
    fireEvent.click(handle);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(handle, { button: 0, clientY: 100 });
    fireEvent.pointerUp(handle, { clientY: 100 });
    fireEvent.click(handle);
    expect(onClose).toHaveBeenCalledOnce();
  });
});
