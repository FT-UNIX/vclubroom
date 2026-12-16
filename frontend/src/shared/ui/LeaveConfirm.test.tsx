import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useUnsaved, hasUnsavedForm, resetUnsaved } from "@/shared/lib/unsaved";
import { TestRouter, type TestRouterHandle } from "@/shared/navigation/testing";
import { useLeaveConfirm } from "./LeaveConfirm";

function Form({ onSaved }: { onSaved?: (allow: () => void) => void }) {
  const [text, setText] = useState("");
  const leave = useLeaveConfirm(() => !!text.trim(), "Your request won't be sent.");
  return (
    <>
      <textarea aria-label="Details" value={text} onChange={(e) => setText(e.target.value)} />
      <button type="button" onClick={() => onSaved?.(leave.allow)}>Send</button>
      {leave.confirm}
    </>
  );
}

function Field({ name }: { name: string }) {
  const [text, setText] = useState("");
  useUnsaved(name, !!text);
  return <input aria-label={name} value={text} onChange={(e) => setText(e.target.value)} />;
}
function Page() {
  const leave = useLeaveConfirm(hasUnsavedForm, "What you changed on your profile won't be saved.");
  return <><Field name="bio" /><Field name="link" />{leave.confirm}</>;
}

let router!: TestRouterHandle;
const renderAt = (ui: React.ReactNode) => render(
  <TestRouter url="/settings/profile" path="/settings/profile" routes={{ "/": <p>Home</p> }} onReady={(handle) => { router = handle; }}>{ui}</TestRouter>);

afterEach(() => { cleanup(); resetUnsaved(); });

describe("leaving a page with unsaved changes (IV17-3, #1385, PT-33)", () => {
  it("goes at once with nothing typed", async () => {
    renderAt(<Form />);
    await act(async () => { await router.navigate("/"); });
    expect(await screen.findByText("Home")).toBeTruthy();
  });

  it("asks with something typed: Keep editing stays (and has the focus), Leave goes", async () => {
    renderAt(<Form />);
    fireEvent.change(screen.getByLabelText("Details"), { target: { value: "the upload fails" } });
    await act(async () => { void router.navigate("/"); });
    expect(await screen.findByRole("heading", { name: "Leave without saving?" })).toBeTruthy();
    expect(screen.getByText("Your request won't be sent.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Keep editing" })));
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Leave without saving?" })).toBeNull());
    expect(router.location().pathname).toBe("/settings/profile");
    expect((screen.getByLabelText("Details") as HTMLTextAreaElement).value).toBe("the upload fails");
    await act(async () => { void router.navigate("/"); });
    fireEvent.click(await screen.findByRole("button", { name: "Leave" }));
    expect(await screen.findByText("Home")).toBeTruthy();
  });

  it("lets a form go where it sends you once it has saved", async () => {
    renderAt(<Form onSaved={(allow) => { allow(); void router.navigate("/"); }} />);
    fireEvent.change(screen.getByLabelText("Details"), { target: { value: "sent" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Home")).toBeTruthy();
  });

  it("asks for a page of several forms when any of them has changes", async () => {
    renderAt(<Page />);
    fireEvent.change(screen.getByLabelText("link"), { target: { value: "github.com/ana" } });
    await act(async () => { void router.navigate("/"); });
    expect(await screen.findByText("What you changed on your profile won't be saved.")).toBeTruthy();
  });
});
