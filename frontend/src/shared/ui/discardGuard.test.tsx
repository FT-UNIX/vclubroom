/* eslint-disable no-restricted-imports -- one shared behaviour checked across eight features' dialogs (#1638) */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestRouter } from "@/shared/navigation/testing";
import { AppDialog } from "@/features/developer/AppDialog";
import { CreateTokenDialog } from "@/features/developer/CreateTokenDialog";
import { RevivalDialog } from "@/features/clubs/RevivalDialog";
import { BusyDateDialog } from "@/features/presence/BusyDateDialog";
import { CustomStatusDialog } from "@/features/presence/CustomStatusDialog";
import { ReportDialog } from "@/features/reports/ReportDialog";
import { RemoveWithReasonDialog } from "@/features/reports/RemoveWithReasonDialog";
import { ConfirmDialog } from "./ConfirmDialog";
import { differs } from "./discardGuard";

vi.mock("@/shared/api/client", () => ({ api: {
  GET: vi.fn((path: string) => Promise.resolve({ data: path === "/api/me/status" ? { mode: "AUTO", text: "", emoji: "" } : null })),
  POST: vi.fn(() => new Promise(() => {})), PUT: vi.fn(() => new Promise(() => {})),
} }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }) }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

function wrap(node: ReactNode) {
  return render(<QueryClientProvider client={new QueryClient()}><TestRouter>{node}</TestRouter></QueryClientProvider>);
}

/** Cancel asks "Discard changes?" with the dialog's line; Keep editing stays; Discard closes. */
async function asksBeforeLosing(line: string, closed: () => void) {
  fireEvent.click(screen.getAllByRole("button", { name: "Cancel" }).at(-1)!);
  const ask = await screen.findByRole("dialog", { name: "Discard changes?" });
  expect(within(ask).getByText(line)).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(within(ask).getByRole("button", { name: "Keep editing" })));   // focused first
  fireEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Discard changes?" })).toBeNull());
  expect(closed).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByRole("button", { name: "Cancel" }).at(-1)!);
  fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
  await waitFor(() => expect(closed).toHaveBeenCalled());
}

describe("Discard changes? (PT-33, #1638)", () => {
  it("counts only real changes: whitespace at the ends doesn't", () => {
    expect(differs({ a: " x ", b: [1] }, { b: [1], a: "x" })).toBe(false);
    expect(differs({ a: "y" }, { a: "x" })).toBe(true);
  });

  it("a report with a reason picked asks first; untouched it closes at once", async () => {
    const close = vi.fn();
    const { unmount } = wrap(<ReportDialog targetType="POST" targetId="p1" open onOpenChange={close} />);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(close).toHaveBeenCalledWith(false);                               // nothing typed: no question
    unmount();
    close.mockClear();
    wrap(<ReportDialog targetType="POST" targetId="p1" open onOpenChange={close} />);
    fireEvent.click(await screen.findByRole("radio", { name: "Spam or advertising" }));
    await asksBeforeLosing("What you typed in this report will be lost.", close);
  });

  it("a revival request with a motivation asks first, naming the club", async () => {
    wrap(<RevivalDialog club={{ id: "c1", slug: "film", name: "Film Society", status: "ARCHIVED", currentEra: 1 }} />);
    fireEvent.click(screen.getByRole("button", { name: /revival|revive/i }));
    fireEvent.change(await screen.findByLabelText("Why bring it back?"), { target: { value: "We're back" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("What you wrote about reviving Film Society will be lost.")).toBeTruthy();
  });

  it("a new status asks first", async () => {
    const close = vi.fn();
    wrap(<CustomStatusDialog open onClose={close} />);
    fireEvent.change(await screen.findByLabelText("Status text"), { target: { value: "Exams" } });
    fireEvent.keyDown(screen.getByLabelText("Status text"), { key: "Escape" });
    expect(await screen.findByText("Your new status won't be saved.")).toBeTruthy();
    expect(close).not.toHaveBeenCalled();
  });

  it("a picked Busy date asks first", async () => {
    const close = vi.fn();
    wrap(<BusyDateDialog open onClose={close} now={new Date("2026-12-13T12:00:00Z")} />);
    fireEvent.change(await screen.findByLabelText("Last busy day"), { target: { value: "2026-12-20" } });
    await asksBeforeLosing("The date you picked won't be saved.", close);
  });

  it("a token being made asks first", async () => {
    const close = vi.fn();
    wrap(<CreateTokenDialog onClose={close} onCreated={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: "My bot" } });
    await asksBeforeLosing("This token won't be created.", close);
  });

  it("changes to an app ask first", async () => {
    const close = vi.fn();
    wrap(<AppDialog onClose={close} onRegistered={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: "Stats" } });
    await asksBeforeLosing("Your changes to this app will be lost.", close);
  });

  it("a typed reason asks first, in a confirm and in a removal", async () => {
    const close = vi.fn();
    const { unmount } = wrap(<ConfirmDialog open title="Disable Ana?" description="…" confirmLabel="Disable" action="disable" withReason
                                            onClose={close} onConfirm={() => Promise.resolve()} />);
    fireEvent.change(await screen.findByRole("textbox"), { target: { value: "spam" } });
    await asksBeforeLosing("The reason you typed will be lost.", close);
    unmount();
    const closeRemoval = vi.fn();
    wrap(<RemoveWithReasonDialog open onClose={closeRemoval} title="Remove this post?" description="…" confirmLabel="Remove" action="remove the post"
                                 onConfirm={() => Promise.resolve()} />);
    fireEvent.click((await screen.findAllByRole("radio"))[0]!);
    await asksBeforeLosing("The reason you typed will be lost.", closeRemoval);
  });

  it("an outside click never closes a form dialog", async () => {
    function Harness() {
      const [open, setOpen] = useState(true);
      return <ReportDialog targetType="POST" targetId="p1" open={open} onOpenChange={setOpen} />;
    }
    wrap(<Harness />);
    const dialog = await screen.findByRole("dialog");
    fireEvent.pointerDown(document.body);
    fireEvent.mouseDown(document.body);
    fireEvent.click(document.body);
    expect(dialog.isConnected).toBe(true);
  });
});
