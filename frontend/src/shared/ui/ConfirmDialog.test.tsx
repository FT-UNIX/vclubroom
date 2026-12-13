import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "./ConfirmDialog";

afterEach(cleanup);

describe("ConfirmDialog (E57-S03)", () => {
  it("shows the busy label while it runs, and closes when it worked", async () => {
    let finish!: () => void;
    const onConfirm = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const onClose = vi.fn();
    render(<ConfirmDialog open title="Delete it?" description="Gone for good." confirmLabel="Delete" busyLabel="Deleting…"
                          onConfirm={onConfirm} onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const busy = await screen.findByRole("button", { name: "Deleting…" });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);

    finish();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("shows a failure inside the dialog and stays open", async () => {
    const onClose = vi.fn();
    render(<ConfirmDialog open title="Delete it?" description="Gone for good." confirmLabel="Delete"
                          onConfirm={() => Promise.reject(new Error("You can't delete the last owner."))} onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect((await screen.findByRole("alert")).textContent).toBe("You can't delete the last owner.");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
  });

  it("danger by default, the plain button for a harmless confirm", () => {
    const { rerender } = render(<ConfirmDialog open title="Delete it?" description="." confirmLabel="Go"
                                               onConfirm={() => Promise.resolve()} onClose={() => {}} />);
    expect(screen.getByRole("button", { name: "Go" }).className).toContain("text-destructive-ink");
    rerender(<ConfirmDialog open tone="default" title="Publish?" description="." confirmLabel="Go"
                            onConfirm={() => Promise.resolve()} onClose={() => {}} />);
    const plain = screen.getByRole("button", { name: "Go" }).className;
    expect(plain).not.toContain("text-destructive-ink");
    expect(plain).toContain("bg-primary");
  });

  it("asks for a required reason, and passes it trimmed", async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    render(<ConfirmDialog open title="Reject it?" description="." confirmLabel="Reject" cancelLabel="Keep it"
                          reason={{ label: "Reason", hint: "The founder sees it.", required: true }}
                          onConfirm={onConfirm} onClose={() => {}} />);

    const confirm = screen.getByRole("button", { name: "Reject" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    expect(screen.getByRole("button", { name: "Keep it" })).toBeTruthy();
    const field = screen.getByLabelText("Reason (required)");
    expect(screen.getByText("The founder sees it.").id).toBe(field.getAttribute("aria-describedby"));

    fireEvent.click(confirm);                                   // empty: the field says so, not the dialog
    expect(field.getAttribute("aria-invalid")).toBe("true");
    const missing = screen.getByText("Write a reason first.");
    expect(field.getAttribute("aria-describedby")).toContain(missing.id);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.change(field, { target: { value: "  Not a club  " } });
    expect(field.getAttribute("aria-invalid")).toBeNull();
    fireEvent.click(confirm);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith("Not a club"));
  });

  it("takes a pasted reason whole, and won't confirm it over 300 characters (FM-1, #1355)", () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    render(<ConfirmDialog open title="Disable?" description="." confirmLabel="Disable" reason={{ label: "Reason", required: true }}
                          onConfirm={onConfirm} onClose={() => {}} />);
    const field = screen.getByLabelText("Reason (required)") as HTMLTextAreaElement;
    expect(field.hasAttribute("maxlength")).toBe(false);
    fireEvent.change(field, { target: { value: "x".repeat(320) } });
    expect(field.value).toHaveLength(320);                                       // nothing cut
    expect(screen.getAllByText("20 characters over")).toHaveLength(2);       // the counter, and said once
    fireEvent.click(screen.getByRole("button", { name: "Disable" }));
    expect(screen.getByText("Use 300 characters or fewer.")).toBeTruthy();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
