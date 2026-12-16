import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appUpdateState, BUILD_VERSION, resetAppUpdate, setVersionCheckForTests } from "@/shared/lib/appUpdate";
import { Dialog, DialogContent, DialogTitle, DialogTrigger, loadDialog, setDialogImportForTests } from "./dialog";
import { DeferredMenu } from "./deferredMenu";
import { lazyDialog } from "./lazyDialog";

// deferredBoundary holds the real sonner (the test setup loads it first): watch that one
const { toast } = await vi.importActual<typeof import("sonner")>("sonner");

const blocked = () => new TypeError("Failed to fetch dynamically imported module: /assets/dialog-real-1.js");
const sameVersion = () => vi.fn(async () => new Response("{}", { status: 401, headers: { "X-Clubroom-Version": "1.5.0" } }));

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  setVersionCheckForTests({ build: "1.5.0", ask: sameVersion() });
});
afterEach(async () => {
  cleanup();
  act(resetAppUpdate);
  setVersionCheckForTests({ build: BUILD_VERSION, ask: () => fetch("/api/me") });
  setDialogImportForTests(() => import("./dialog-real"));
  await loadDialog();
  vi.restoreAllMocks();
});

const SAID = "Couldn't open this. Try again.";

describe("the first press on a part whose code didn't load says so (P1699-4), and focus stays (P1699-5)", () => {
  it("a dialog trigger: the warm-up failed, the first press toasts, and focus is back on the trigger", async () => {
    const error = vi.spyOn(toast, "error").mockImplementation(() => "");
    setDialogImportForTests(() => Promise.reject(blocked()));
    render(<Dialog><DialogTrigger>Edit</DialogTrigger><DialogContent><DialogTitle>Edit it</DialogTitle></DialogContent></Dialog>);
    const trigger = screen.getByRole("button", { name: "Edit" });
    trigger.focus();
    await act(async () => { fireEvent.pointerEnter(trigger); });          // the warm-up, failing
    await act(async () => { fireEvent.click(trigger); });
    await waitFor(() => expect(error).toHaveBeenCalledWith(SAID));
    expect(error).toHaveBeenCalledTimes(1);
    expect(appUpdateState().behind).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit" })));
  });

  it("a controlled dialog opened by its own button", async () => {
    const error = vi.spyOn(toast, "error").mockImplementation(() => "");
    setDialogImportForTests(() => Promise.reject(blocked()));
    function Owner() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Delete</button>
          <Dialog open={open} onOpenChange={setOpen}><DialogContent><DialogTitle>Delete it?</DialogTitle></DialogContent></Dialog>
        </>
      );
    }
    render(<Owner />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Delete" })); });
    await waitFor(() => expect(error).toHaveBeenCalledWith(SAID));
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("a layout menu: the warm-up failed, the first click toasts, and focus is back on the trigger", async () => {
    const error = vi.spyOn(toast, "error").mockImplementation(() => "");
    const load = vi.fn(() => Promise.reject(blocked()));
    render(<DeferredMenu load={load} menu={() => <p>the menu</p>} trigger={(props) => <button {...props}>Account menu</button>} />);
    const trigger = screen.getByRole("button", { name: "Account menu" });
    trigger.focus();
    await act(async () => { fireEvent.pointerEnter(trigger); });
    await act(async () => { fireEvent.click(trigger); });
    await waitFor(() => expect(error).toHaveBeenCalledWith(SAID));
    expect(error).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Account menu" })));
  });

  it("a lazy dialog: the warm-up failed, the first open toasts", async () => {
    const error = vi.spyOn(toast, "error").mockImplementation(() => "");
    const Form = lazyDialog<{ open: boolean; onClose: () => void }>(() => Promise.reject(blocked()));
    await Form.preload().catch(() => {});
    render(<Form.Dialog open onClose={vi.fn()} />);
    await waitFor(() => expect(error).toHaveBeenCalledWith(SAID));
    expect(error).toHaveBeenCalledTimes(1);
  });
});
