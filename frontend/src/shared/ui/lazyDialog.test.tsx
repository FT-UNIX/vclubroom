import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { lazyDialog } from "./lazyDialog";

afterEach(cleanup);

function Real({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent><DialogTitle>Leave?</DialogTitle><button type="button">Leave</button></DialogContent>
    </Dialog>
  );
}

describe("lazyDialog (#1556)", () => {
  it("loads on first open, moves focus inside after a slow load, and Escape gives it back to the trigger", async () => {
    let arrive!: () => void;
    const { Dialog: Lazy, useLoading } = lazyDialog<{ open: boolean; onClose: () => void }>(
      () => new Promise((resolve) => { arrive = () => resolve(Real); }));
    function Page() {
      const [open, setOpen] = useState(false);
      const loading = useLoading(open);
      return <>
        <button type="button" aria-busy={loading || undefined} onClick={() => setOpen(true)}>Leave club</button>
        <Lazy open={open} onClose={() => setOpen(false)} />
      </>;
    }
    render(<Page />);
    const trigger = screen.getByRole("button", { name: "Leave club" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-busy")).toBe("true");              // still loading: the trigger says so
    await act(async () => { arrive(); });
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect(trigger.getAttribute("aria-busy")).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("preloads once, and a press after the preload opens at once", async () => {
    let loads = 0;
    const { Dialog: Lazy, preload } = lazyDialog<{ open: boolean; onClose: () => void }>(async () => { loads++; return Real; });
    await preload();
    await preload();
    expect(loads).toBe(1);
    render(<Lazy open onClose={() => {}} />);
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });
});
