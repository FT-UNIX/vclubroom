import { act } from "@testing-library/react";

type UndoOptions = { duration?: number; onAutoClose?: () => void; action?: { label: string; onClick: () => void } };

/**
 * For tests that mock sonner (`toast.success: vi.fn()`): the last Undo toast `useUndoable` showed, with its message,
 * and ways to let it run out (the action happens) or press Undo.
 */
export function lastUndoToast(success: unknown) {
  const calls = (success as { mock: { calls: [string, UndoOptions?][] } }).mock.calls;
  const call = [...calls].reverse().find(([, options]) => options?.action?.label === "Undo");
  if (!call) throw new Error("No Undo toast was shown");
  const [message, options] = call;
  return {
    message,
    expire: () => act(() => options!.onAutoClose!()),
    undo: () => act(() => options!.action!.onClick()),
  };
}
