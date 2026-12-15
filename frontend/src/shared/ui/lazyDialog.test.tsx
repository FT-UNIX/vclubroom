import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { lazyDialog } from "./lazyDialog";

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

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

  it("keeps the page when a load fails, closes, says so, and loads afresh on the next open (F1556-1)", async () => {
    let tries = 0;
    const { Dialog: Lazy } = lazyDialog<{ open: boolean; onClose: () => void }>(async () => {
      tries++;
      if (tries === 1) throw new TypeError("Failed to fetch");      // a network failure: a toast (a stale chunk raises the update bar, HR-1)
      return Real;
    });
    function Page() {
      const [open, setOpen] = useState(false);
      return <>
        <p>the club page</p>
        <button type="button" onClick={() => setOpen(true)}>Leave club</button>
        <Lazy open={open} onClose={() => setOpen(false)} />
      </>;
    }
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});   // React reports the caught error
    // the failure words come from deferredBoundary, which the test setup loads (with the real sonner) before vi.mock
    const said = vi.spyOn((await vi.importActual<typeof import("sonner")>("sonner")).toast, "error").mockImplementation(() => "");
    render(<Page />);
    fireEvent.click(screen.getByRole("button", { name: "Leave club" }));
    await waitFor(() => expect(said).toHaveBeenCalledWith("Couldn't open this. Try again."));
    expect(screen.getByText("the club page")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Leave club" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(tries).toBe(2);
    quiet.mockRestore();
  });
});
