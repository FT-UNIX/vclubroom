import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePendingSends } from "./usePendingSends";

afterEach(cleanup);

function Outbox({ send, known = [] }: { send: (body: string, nonce: string) => Promise<unknown>; known?: string[] }) {
  const outbox = usePendingSends<string>(send, (nonce) => known.includes(nonce));
  return (
    <>
      <button onClick={() => outbox.send("hello")}>Send</button>
      <ul>
        {outbox.waiting.map((p) => (
          <li key={p.nonce} data-nonce={p.nonce}>
            {p.payload} {p.error === undefined ? "sending" : `failed: ${p.error}`}
            <button onClick={() => outbox.retry(p.nonce)}>Retry</button>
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
    const send = vi.fn().mockRejectedValueOnce(new Error("You can't message Carol.")).mockReturnValue(new Promise(() => {}));
    render(<Outbox send={send} />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/failed: You can't message Carol\./)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByText(/hello sending/)).toBeTruthy();
    expect(send.mock.calls[1]![1]).toBe(send.mock.calls[0]![1]);

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.queryByText(/hello/)).toBeNull();
  });

  it("Retry sends to where it was written, even if the place has changed since (#951)", async () => {
    // the retry gets a promise too: a bare vi.fn() returns undefined, and the outbox's .then on it threw unhandled
    const toA = vi.fn().mockRejectedValueOnce(new Error("offline")).mockReturnValue(new Promise(() => {}));
    const toB = vi.fn(() => new Promise(() => {}));
    const { rerender } = render(<Outbox send={toA} />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/failed: offline/)).toBeTruthy();
    rerender(<Outbox send={toB} />);                                   // the same outbox, now for another place

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(toA).toHaveBeenCalledTimes(2);
    expect(toB).not.toHaveBeenCalled();
  });
});
