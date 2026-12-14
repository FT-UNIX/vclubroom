import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "./ConfirmDialog";

afterEach(cleanup);

describe("ConfirmDialog (E57-S03)", () => {
  it("shows the busy label while it runs, keeping focus on it, and closes when it worked (AX-2, #1146)", async () => {
    let finish!: () => void;
    const onConfirm = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const onClose = vi.fn();
    render(<ConfirmDialog action="do it" open title="Delete it?" description="Gone for good." confirmLabel="Delete" busyLabel="Deleting…"
                          onConfirm={onConfirm} onClose={onClose} />);

    // the dialog places its first focus itself, a moment after opening: let it, then focus Delete as a person would
    await waitFor(() => expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true));
    const button = screen.getByRole("button", { name: "Delete" });
    button.focus();
    fireEvent.click(button);
    const busy = await screen.findByRole("button", { name: "Deleting…" });
    // aria-disabled, not disabled: still focused, still heard, and presses are ignored
    expect((busy as HTMLButtonElement).disabled).toBe(false);
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(busy);
    fireEvent.click(busy);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(cancel);
    expect(onClose).not.toHaveBeenCalled();

    finish();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("shows a failure inside the dialog, in our words, and stays open", async () => {
    const onClose = vi.fn();
    render(<ConfirmDialog action="do it" open title="Delete it?" description="Gone for good." confirmLabel="Delete"
                          onConfirm={() => Promise.reject(new Error("raw: the last owner"))} onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't do it. Try again.");   // #1348: never the error's text
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
  });

  it("danger by default, the plain button for a harmless confirm", () => {
    const { rerender } = render(<ConfirmDialog action="do it" open title="Delete it?" description="." confirmLabel="Go"
                                               onConfirm={() => Promise.resolve()} onClose={() => {}} />);
    expect(screen.getByRole("button", { name: "Go" }).className).toContain("text-destructive-ink");
    rerender(<ConfirmDialog action="do it" open tone="default" title="Publish?" description="." confirmLabel="Go"
                            onConfirm={() => Promise.resolve()} onClose={() => {}} />);
    const plain = screen.getByRole("button", { name: "Go" }).className;
    expect(plain).not.toContain("text-destructive-ink");
    expect(plain).toContain("bg-primary");
  });

  it("asks for a required reason, and passes it trimmed", async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    render(<ConfirmDialog action="do it" open title="Reject it?" description="." confirmLabel="Reject" cancelLabel="Keep it"
                          reason={{ label: "Reason", hint: "The founder sees it.", required: true }}
                          onConfirm={onConfirm} onClose={() => {}} />);

    const confirm = screen.getByRole("button", { name: "Reject" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    expect(screen.getByRole("button", { name: "Keep it" })).toBeTruthy();
    const field = screen.getByLabelText("Reason (required)");
    expect(screen.getByText("The founder sees it.").id).toBe(field.getAttribute("aria-describedby"));

    fireEvent.click(confirm);                                   // empty: the field says so, not the dialog
    expect(field.getAttribute("aria-invalid")).toBe("true");
    const missing = screen.getByText("Add a reason. It goes in the audit log.");
    expect(field.getAttribute("aria-describedby")).toContain(missing.id);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.change(field, { target: { value: "  Not a club  " } });
    expect(field.getAttribute("aria-invalid")).toBeNull();
    fireEvent.click(confirm);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith("Not a club"));
  });

  it("takes a pasted reason whole, and won't confirm it over the limit (FM-1, #1355; PT-31)", () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    render(<ConfirmDialog action="disable it" open title="Disable?" description="." confirmLabel="Disable" reason={{ label: "Reason", required: true }}
                          onConfirm={onConfirm} onClose={() => {}} />);
    const field = screen.getByLabelText("Reason (required)") as HTMLTextAreaElement;
    expect(field.hasAttribute("maxlength")).toBe(false);
    fireEvent.change(field, { target: { value: "x".repeat(520) } });
    expect(field.value).toHaveLength(520);                                       // nothing cut
    fireEvent.click(screen.getByRole("button", { name: "Disable" }));
    expect(screen.getByText("Use 500 characters or fewer. You're 20 over.")).toBeTruthy();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
