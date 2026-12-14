import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dropHeldSends } from "@/shared/lib/heldSends";
import { useUndoable } from "./useUndoable";
import { lastUndoToast } from "./undoTesting";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(() => "toast-1"), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }) }));

function List({ commit, keepHidden }: { commit: (id: string) => Promise<unknown>; keepHidden?: boolean }) {
  const undo = useUndoable();
  return (
    <ul>
      {["a", "b"].filter((id) => !undo.isHidden(id)).map((id) => (
        <li key={id}>
          {id} <button onClick={() => undo.run(id, { message: `Removed ${id}.`, action: "remove it", keepHidden, commit: () => commit(id) })}>Remove {id}</button>
        </li>
      ))}
    </ul>
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useUndoable (E57-S03)", () => {
  it("hides at once and calls the server only when the toast runs out", async () => {
    const commit = vi.fn().mockResolvedValue(undefined);
    render(<List commit={commit} keepHidden />);
    fireEvent.click(screen.getByRole("button", { name: "Remove a" }));

    expect(screen.queryByText("Remove a")).toBeNull();
    const shown = lastUndoToast(toast);
    expect(shown.message).toBe("Removed a.");
    expect(vi.mocked(toast).mock.calls[0]?.[1]).toMatchObject({ duration: 10_000 });            // neutral, no success icon
    expect(toast.success).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();

    shown.expire();
    expect(commit).toHaveBeenCalledWith("a");
    await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Remove a")).toBeNull();                  // kept hidden
  });

  it("Undo brings it back and never calls the server", () => {
    const commit = vi.fn().mockResolvedValue(undefined);
    render(<List commit={commit} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove b" }));
    const shown = lastUndoToast(toast);

    shown.undo();
    shown.expire();                                                     // sonner doesn't, but it must not count
    expect(screen.getByRole("button", { name: "Remove b" })).toBeTruthy();
    expect(commit).not.toHaveBeenCalled();
  });

  it("a failed call brings it back with the error", async () => {
    const commit = vi.fn().mockRejectedValue(new Error("raw words"));
    render(<List commit={commit} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove a" }));
    lastUndoToast(toast).expire();

    expect(await screen.findByRole("button", { name: "Remove a" })).toBeTruthy();
    expect(toast.error).toHaveBeenCalledWith("Couldn't remove it. Try again.", expect.anything());   // #1348: the action's words
  });

  it("leaving the page does what's waiting at once", () => {
    const commit = vi.fn().mockResolvedValue(undefined);
    const { unmount } = render(<List commit={commit} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove a" }));
    unmount();
    expect(commit).toHaveBeenCalledWith("a");
    expect(toast.dismiss).toHaveBeenCalledWith("toast-1");              // no Undo left that can't undo (#1168)
    lastUndoToast(toast).expire();
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("closing or reloading the tab does what's waiting too", () => {
    const commit = vi.fn().mockResolvedValue(undefined);
    render(<List commit={commit} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove b" }));
    window.dispatchEvent(new Event("pagehide"));
    expect(commit).toHaveBeenCalledWith("b");
  });

  it("drops what's waiting, unsent, when the person changes (#1398): not on the reload's pagehide, nor when its toast goes", () => {
    const commit = vi.fn().mockResolvedValue(undefined);
    const { unmount } = render(<List commit={commit} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove a" }));
    const shown = lastUndoToast(toast);
    dropHeldSends();
    expect(toast.dismiss).toHaveBeenCalledWith("toast-1");
    window.dispatchEvent(new Event("pagehide"));
    shown.expire();
    unmount();
    expect(commit).not.toHaveBeenCalled();
  });
});
