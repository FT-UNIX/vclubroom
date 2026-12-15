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
