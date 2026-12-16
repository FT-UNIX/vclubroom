import { act, cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { layersLeaveByNavigation, resetBackLayers, useBackLayer } from "./backLayer";

/** A layer as the shared Dialog drives it: open, and closed by its onClose unless it refuses (unsaved input). */
let controls: Record<string, { open: () => void; close: () => void }> = {};
function Layer({ name, refuse = false }: { name: string; refuse?: boolean }) {
  const [open, setOpen] = useState(false);
  controls[name] = { open: () => setOpen(true), close: () => setOpen(false) };
  useBackLayer(open, () => { if (!refuse) setOpen(false); });
  return open ? <p>{name} open</p> : null;
}

const depth = () => window.history.length;
/** jsdom's history.back() is async (a popstate on a task); wait for it. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

beforeEach(() => {
  controls = {};
  resetBackLayers();
});
afterEach(cleanup);

describe("Back closes the top layer before it navigates (PT-33, #1614)", () => {
  it("pushes one entry on open and takes it away on close, so Back never does nothing", async () => {
    const { queryByText } = render(<Layer name="sheet" />);
    const before = depth();
    act(() => controls.sheet!.open());
    expect(depth()).toBe(before + 1);
    expect(window.history.state.clubroomLayers).toHaveLength(1);
    act(() => controls.sheet!.close());
    await settle();
    expect(window.history.state?.clubroomLayers ?? []).toHaveLength(0);
    expect(queryByText("sheet open")).toBeNull();
  });

  it("never undoes a navigation the app started from inside it: closing then leaves its entry (#1867)", async () => {
    render(<Layer name="confirm" />);
    act(() => controls.confirm!.open());
    const back = vi.spyOn(window.history, "back");
    // Go to Ownership: the app navigates, but the router moves only once the page's code has loaded, so the address
    // hasn't changed yet when the dialog closes
    act(() => layersLeaveByNavigation());
    act(() => controls.confirm!.close());
    await settle();
    expect(back).not.toHaveBeenCalled();                                      // would have popped the navigation away
    expect(window.history.state.clubroomLayers).toHaveLength(1);              // its entry stays, for Back to skip
    back.mockRestore();
    act(() => window.history.back());                                         // this test's history, put back
    await settle();
  });

  it("still takes its entry away on an ordinary close afterwards (#1867)", async () => {
    render(<Layer name="sheet" />);
    act(() => controls.sheet!.open());
    act(() => controls.sheet!.close());
    await settle();
    expect(window.history.state?.clubroomLayers ?? []).toHaveLength(0);
  });

  it("closes the layer on Back, the top one only when layers are nested", async () => {
    const { queryByText } = render(<><Layer name="sheet" /><Layer name="dialog" /></>);
    act(() => controls.sheet!.open());
    act(() => controls.dialog!.open());
    expect(window.history.state.clubroomLayers).toHaveLength(2);
    act(() => window.history.back());
    await settle();
    expect(queryByText("dialog open")).toBeNull();
    expect(queryByText("sheet open")).toBeTruthy();
    act(() => window.history.back());
    await settle();
    expect(queryByText("sheet open")).toBeNull();
  });

  it("puts the entry back when the layer stays open (it asks before losing input)", async () => {
    const { queryByText } = render(<Layer name="form" refuse />);
    act(() => controls.form!.open());
    act(() => window.history.back());
    await settle();
    expect(queryByText("form open")).toBeTruthy();
    expect(window.history.state.clubroomLayers).toHaveLength(1);       // so the next Back still closes, not navigates
  });
});
