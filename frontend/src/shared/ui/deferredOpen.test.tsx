import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { type FC, startTransition, Suspense, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deferredModule } from "./deferred";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("deferredModule, opening while its chunk is slow (#1693)", () => {
  it("opens on the first activation even when the chunk is slow, and React keeps what the render set", async () => {
    let arrive!: (module: { Box: FC<{ text: string }> }) => void;
    const deferred = deferredModule(() => new Promise<{ Box: FC<{ text: string }> }>((resolve) => { arrive = resolve; }));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    function Live() {
      const { Box } = deferred.use();
      const [text] = useState("opened");
      return <Box text={text} />;
    }
    function Opener() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => startTransition(() => setOpen(true))}>Open</button>
          <Suspense fallback={<p>loading</p>}>{open && <Live />}</Suspense>
        </>
      );
    }
    render(<Opener />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open" })); });   // the first and only tap
    await act(async () => { arrive({ Box: ({ text }) => <p>{text}</p> }); });
    expect(await screen.findByText("opened")).toBeTruthy();
    expect(errors.mock.calls.flat().join(" ")).not.toMatch(/did not call use\(\)/);
  });

  it("once loaded, renders at once without suspending", async () => {
    const deferred = deferredModule(() => Promise.resolve({ word: "ready" }));
    await deferred.load();
    function Now() { return <p>{deferred.use().word}</p>; }
    render(<Suspense fallback={<p>loading</p>}><Now /></Suspense>);
    expect(screen.getByText("ready")).toBeTruthy();                       // no fallback first
  });
});
