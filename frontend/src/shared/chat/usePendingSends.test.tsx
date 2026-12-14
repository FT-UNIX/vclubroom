import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setSignedInAs } from "@/shared/lib/signedInAs";
import { keepUnsentAsDrafts, SEND_TIMEOUT_MS, usePendingSends } from "./usePendingSends";

afterEach(cleanup);

function Outbox({ send, known = [], text = "hello", place }: { send: (body: string, nonce: string) => Promise<unknown>; known?: string[]; text?: string; place?: string }) {
  const outbox = usePendingSends<string>(send, (nonce) => known.includes(nonce), place);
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

  it("never sends A's unsent message as B, nor gives it back to B (#1188, shared computers)", async () => {
    setSignedInAs("u-a");
    const send = vi.fn<(body: string, nonce: string) => Promise<void>>(() => Promise.reject(new TypeError("Failed to fetch")));
    const { unmount } = render(<Outbox send={send} text="from A" place="channel-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/from A failed/)).toBeTruthy();
    unmount();                                                   // A logs out from the menu
    act(() => setSignedInAs(null));
    act(() => setSignedInAs("u-b"));                             // B logs in with a password, in the same tab
    render(<Outbox send={send} text="from B" place="channel-1" />);     // the same place: A's outbox would show here
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(send).toHaveBeenCalledTimes(1);                       // only A's own try, never again as B
    expect(screen.queryByText(/from A/)).toBeNull();
  });
});

describe("keepUnsentAsDrafts (UP-1, U-142 A)", () => {
  function Place({ place, fails, body }: { place: string; fails: boolean; body: string }) {
    const outbox = usePendingSends<{ body: string }>(() => (fails ? Promise.reject(new Error("offline")) : new Promise(() => {})), () => false, place);
    return <button onClick={() => outbox.send({ body })}>Send in {place}</button>;
  }

  it("puts a place's failed text back above its draft before a reload, but not what's still sending", async () => {
    render(<><Place place="dm-failed" fails body="not sent" /><Place place="dm-sending" fails={false} body="still sending" /></>);
    fireEvent.click(screen.getByRole("button", { name: "Send in dm-failed" }));
    fireEvent.click(screen.getByRole("button", { name: "Send in dm-sending" }));
    await act(async () => { await Promise.resolve(); });
    const drafts = new Map([["dm-failed", "half a thought"]]);
    keepUnsentAsDrafts((place) => drafts.get(place) ?? "", (place, body) => { drafts.set(place, body); });
    expect(drafts.get("dm-failed")).toBe("not sent\n\nhalf a thought");
    expect(drafts.has("dm-sending")).toBe(false);                       // the server may have it already
  });
});
