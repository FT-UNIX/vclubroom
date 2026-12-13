import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetOutboxes, SEND_TIMEOUT_MS, usePendingSends } from "./usePendingSends";

afterEach(cleanup);

function Outbox({ send, known = [], text = "hello", place, owner }: {
  send: (body: string, nonce: string) => Promise<unknown>; known?: string[]; text?: string; place?: string; owner?: string;
}) {
  const outbox = usePendingSends<string>(send, (nonce) => known.includes(nonce), place, owner);
  return (
    <>
      <button onClick={() => outbox.send(text)}>Send</button>
      <button onClick={outbox.retryAll}>Try all again ({outbox.failed})</button>
      <ul>
        {outbox.waiting.map((p) => (
          <li key={p.nonce} data-nonce={p.nonce}>
            {p.payload} {p.error === undefined ? "sending" : `failed: ${p.error}`}
            <button onClick={() => outbox.retry(p.nonce)}>Try again</button>
            <button onClick={() => outbox.discard(p.nonce)}>Delete</button>
          </li>
        ))}
      </ul>
    </>
  );
}

describe("usePendingSends (E58-S02)", () => {
  it("shows the message at once, and drops it when the server has it", async () => {
    let done!: () => void;
    const send = vi.fn<(body: string, nonce: string) => Promise<void>>(() => new Promise<void>((resolve) => { done = resolve; }));
    render(<Outbox send={send} />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.getByText(/hello sending/)).toBeTruthy();
    expect(send).toHaveBeenCalledWith("hello", expect.stringMatching(/^[0-9a-f-]{36}$/));
    await act(async () => done());
    expect(screen.queryByText(/hello/)).toBeNull();
  });

  it("hides it as soon as its copy is loaded, even before the answer (the push came first)", () => {
    const send = vi.fn<(body: string, nonce: string) => Promise<void>>(() => new Promise<void>(() => {}));
    const { rerender } = render(<Outbox send={send} />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const nonce = send.mock.calls[0]![1];
    rerender(<Outbox send={send} known={[nonce]} />);
    expect(screen.queryByText(/hello/)).toBeNull();
  });

  it("a failure stays as Not sent; Retry sends the same nonce again, Delete drops it", async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error("Failed to fetch, raw")).mockReturnValue(new Promise(() => {}));
    render(<Outbox send={send} />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    // MG-1: failureText's words, never the error's own text
    expect(await screen.findByText(/failed: Couldn't send this\. Try again\./)).toBeTruthy();
    expect(screen.queryByText(/raw/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText(/hello sending/)).toBeTruthy();
    expect(send.mock.calls[1]![1]).toBe(send.mock.calls[0]![1]);

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.queryByText(/hello/)).toBeNull();
  });

  it("Retry sends to where it was written, even if the place has changed since (#951)", async () => {
    // the retry gets a promise too: a bare vi.fn() returns undefined, and the outbox's .then on it threw unhandled
    const toA = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockReturnValue(new Promise(() => {}));
    const toB = vi.fn(() => new Promise(() => {}));
    const { rerender } = render(<Outbox send={toA} />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/failed: You're offline\./)).toBeTruthy();
    rerender(<Outbox send={toB} />);                                   // the same outbox, now for another place

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(toA).toHaveBeenCalledTimes(2);
    expect(toB).not.toHaveBeenCalled();
  });

  it("sends one at a time, in order (PK-2)", async () => {
    const answers: (() => void)[] = [];
    const send = vi.fn<(body: string, nonce: string) => Promise<void>>(() => new Promise<void>((resolve) => { answers.push(resolve); }));
    const { rerender } = render(<Outbox send={send} text="one" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    rerender(<Outbox send={send} text="two" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(send.mock.calls.map(([body]) => body)).toEqual(["one"]);      // two waits its turn
    await act(async () => answers[0]!());
    expect(send.mock.calls.map(([body]) => body)).toEqual(["one", "two"]);
  });

  it("no answer in 15 s is Not sent, and the ones after it are held; Retry all sends them in order (PK-2)", async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn<(body: string, nonce: string) => Promise<void>>(() => new Promise<void>(() => {}));
      const { rerender } = render(<Outbox send={send} text="one" />);
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      rerender(<Outbox send={send} text="two" />);
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await act(async () => { await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS); });
      expect(screen.getByText("one failed:")).toBeTruthy();
      expect(screen.getByText("two failed:")).toBeTruthy();                // held, not sent behind it
      expect(send).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: "Try all again (2)" })).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Try all again (2)" }));
      expect(send.mock.calls.map(([body]) => body)).toEqual(["one", "one"]);   // the first again, the second after it
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends again by itself when the browser is back online (PK-2)", async () => {
    const send = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockReturnValue(new Promise(() => {}));
    render(<Outbox send={send} />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/failed: You're offline\./)).toBeTruthy();
    act(() => { window.dispatchEvent(new Event("online")); });
    expect(screen.getByText(/hello sending/)).toBeTruthy();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("keeps a place's unsent messages for their writer across a reload, as Not sent, and sends nothing by itself (#1365)", async () => {
    const send = vi.fn<(body: string, nonce: string) => Promise<void>>(() => new Promise<void>(() => {}));
    render(<Outbox send={send} place="dm.c1" owner="ana" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const nonce = send.mock.calls[0]![1];
    cleanup();
    forgetOutboxes();                                                      // the reload: memory gone, the tab's storage kept

    const after = vi.fn<(body: string, nonce: string) => Promise<void>>(() => new Promise<void>(() => {}));
    render(<Outbox send={after} place="dm.c1" owner="ana" />);
    expect(screen.getByText(/hello failed: /)).toBeTruthy();                // Not sent, with Try again
    expect(after).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(after).toHaveBeenCalledWith("hello", nonce);                    // the same nonce: never a second copy
    cleanup();
    forgetOutboxes();

    render(<Outbox send={after} place="dm.c1" owner="bea" />);              // someone else in this tab sees none of it
    expect(screen.queryByText(/hello/)).toBeNull();
  });

  it("forgets a message once it's sent or deleted, so a reload doesn't bring it back (#1365)", async () => {
    let done!: () => void;
    const send = vi.fn<(body: string, nonce: string) => Promise<void>>(() => new Promise<void>((resolve) => { done = resolve; }));
    render(<Outbox send={send} place="dm.c2" owner="ana" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await act(async () => done());
    cleanup();
    forgetOutboxes();
    render(<Outbox send={send} place="dm.c2" owner="ana" />);
    expect(screen.queryByText(/hello/)).toBeNull();
  });
});
