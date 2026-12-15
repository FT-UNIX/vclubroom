import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appUpdateState, resetAppUpdate } from "@/shared/lib/appUpdate";
import { DeferredMenu } from "./deferredMenu";
import { lazyDialog } from "./lazyDialog";

// deferredBoundary is loaded by the test setup (it preloads dialogs) before any vi.mock here, so it holds the real
// sonner: watch that one
const { toast } = await vi.importActual<typeof import("sonner")>("sonner");
const toastError = () => vi.spyOn(toast, "error").mockImplementation(() => "");

const stale = () => new TypeError("Failed to fetch dynamically imported module: /assets/menu-old.js");

afterEach(() => {
  cleanup();
  act(resetAppUpdate);
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("an on-demand part whose code doesn't load (the headroom review, #1697)", () => {
  it("a layout menu keeps the page and its trigger, raises the update bar after a deploy, and retries on the next click", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const error = toastError();
    const load = vi.fn().mockRejectedValueOnce(stale()).mockResolvedValue({ Menu: () => <p>the menu</p> });
    render(
      <main>
        <h1>The page</h1>
        <DeferredMenu load={load} menu={(m: { Menu: () => React.ReactNode }) => <m.Menu />}
                      trigger={(props) => <button {...props}>Account menu</button>} />
      </main>,
    );
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Account menu" })); });
    expect(await screen.findByRole("button", { name: "Account menu" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "The page" })).toBeTruthy();
    expect(appUpdateState().behind).toBe(true);                          // the update bar, no toast
    expect(error).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Account menu" })); });
    expect(await screen.findByText("the menu")).toBeTruthy();
  });

  it("a dialog that doesn't load after a deploy raises the update bar instead of a toast (HR-1)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const error = toastError();
    const Form = lazyDialog<{ open: boolean; onClose: () => void }>(() => Promise.reject(stale()));
    const onClose = vi.fn();
    render(<Form.Dialog open onClose={onClose} />);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(appUpdateState().behind).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });

  it("offline, a dialog that doesn't load says so in a toast", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const error = toastError();
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    const Form = lazyDialog<{ open: boolean; onClose: () => void }>(() => Promise.reject(new TypeError("Failed to fetch")));
    render(<Form.Dialog open onClose={vi.fn()} />);
    await waitFor(() => expect(error).toHaveBeenCalledWith("You're offline. Try again when you're back."));
    expect(appUpdateState().behind).toBe(false);
    vi.unstubAllGlobals();
  });
});

describe("a defaultOpen menu whose code never loads (the code review of af076755)", () => {
  it("shows its trigger, tries once and says so once, instead of retrying in a loop", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const error = toastError();
    const { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, setMenuImportForTests } = await import("./dropdown-menu");
    let tries = 0;
    setMenuImportForTests(() => { tries++; return Promise.reject(new TypeError("Failed to fetch")); });
    try {
      await act(async () => {
        render(
          <DropdownMenu defaultOpen>
            <DropdownMenuTrigger>Account menu</DropdownMenuTrigger>
            <DropdownMenuContent><DropdownMenuItem>Settings</DropdownMenuItem></DropdownMenuContent>
          </DropdownMenu>,
        );
      });
      await waitFor(() => expect(error).toHaveBeenCalledTimes(1));
      await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
      expect(tries).toBe(1);
      expect(error).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: "Account menu" })).toBeTruthy();
    } finally {
      setMenuImportForTests(() => import("./dropdown-menu-real"));
    }
  });
});

describe("a bug inside an on-demand part (the code review of af076755)", () => {
  it("goes on to the page's error boundary, never read as a load failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const error = toastError();
    const { Component } = await import("react");
    class Page extends Component<{ children: React.ReactNode }, { crashed: boolean }> {
      state = { crashed: false };
      static getDerivedStateFromError() { return { crashed: true }; }
      render() { return this.state.crashed ? <p>the error page</p> : this.props.children; }
    }
    const Broken = lazyDialog<{ open: boolean; onClose: () => void }>(() => Promise.resolve(() => { throw new Error("a bug"); }));
    await act(async () => { render(<Page><Broken.Dialog open onClose={vi.fn()} /></Page>); });
    expect(await screen.findByText("the error page")).toBeTruthy();
    expect(error).not.toHaveBeenCalled();
    expect(appUpdateState().behind).toBe(false);
  });
});

describe("a controlled dialog whose code failed once (the code review of 221ee5a9)", () => {
  it("loads afresh when its owner opens it again, instead of failing at once for the rest of the visit", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    toastError();
    const { useState } = await import("react");
    const { Dialog, DialogContent, DialogTitle, setDialogImportForTests } = await import("./dialog");
    let tries = 0;
    setDialogImportForTests(async () => {
      tries++;
      if (tries === 1) throw new TypeError("Failed to fetch");
      return import("./dialog-real");
    });
    function Owner() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Report</button>
          <Dialog open={open} onOpenChange={setOpen}><DialogContent><DialogTitle>Report this post</DialogTitle></DialogContent></Dialog>
        </>
      );
    }
    try {
      render(<Owner />);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Report" })); });
      await waitFor(() => expect(tries).toBe(1));
      expect(screen.queryByRole("dialog")).toBeNull();                     // failed, and handed back closed
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Report" })); });
      expect(await screen.findByRole("dialog", { name: "Report this post" })).toBeTruthy();
      expect(tries).toBe(2);
    } finally {
      setDialogImportForTests(() => import("./dialog-real"));
    }
  });
});
