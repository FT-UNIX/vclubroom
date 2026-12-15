import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSignedInAs } from "@/shared/lib/signedInAs";
import { dropOutboxes, usePendingSends } from "./usePendingSends";

function Outbox({ send, known = [] }: { send: (body: string, nonce: string) => Promise<unknown>; known?: string[] }) {
  const outbox = usePendingSends<string>(send, (nonce) => known.includes(nonce), "channel:7",
    { keep: (body) => body, valid: (body): body is string => typeof body === "string" });
  return (
    <>
      <button onClick={() => outbox.send("see you at 6")}>Send</button>
      <ul>
        {outbox.waiting.map((p) => (
          <li key={p.nonce} data-nonce={p.nonce}>
            {p.payload} {p.error === undefined ? "sending" : "not sent"}
            <button onClick={() => outbox.retry(p.nonce)}>Try again</button>
          </li>
        ))}
      </ul>
    </>
  );
}

beforeEach(() => { act(() => setSignedInAs("ana")); });
afterEach(() => { cleanup(); dropOutboxes(); sessionStorage.clear(); act(() => setSignedInAs(null)); });

describe("the chat outbox across a reload (#1365)", () => {
  it("brings back what wasn't sent, as Not sent, and Try again sends it with the same nonce", async () => {
    const failing = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
    render(<Outbox send={failing} />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/see you at 6 not sent/)).toBeTruthy();
    const nonce = screen.getByText(/see you at 6/).closest("li")!.getAttribute("data-nonce")!;

    cleanup();
    act(() => dropOutboxes());                                       // the reload: memory gone, this tab's storage kept
    const working = vi.fn(() => Promise.resolve());
    render(<Outbox send={working} />);
    expect(screen.getByText(/see you at 6 not sent/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await vi.waitFor(() => expect(working).toHaveBeenCalledWith("see you at 6", nonce));   // never a second copy
  });

  it("drops one the server already has, and keeps nothing for someone else", async () => {
    render(<Outbox send={() => Promise.reject(new TypeError("Failed to fetch"))} />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const nonce = (await screen.findByText(/not sent/)).closest("li")!.getAttribute("data-nonce")!;
    cleanup();
    act(() => dropOutboxes());
    render(<Outbox send={() => Promise.resolve()} known={[nonce]} />);
    await vi.waitFor(() => expect(screen.queryByText(/see you at 6/)).toBeNull());

    cleanup();
    act(() => { dropOutboxes(); setSignedInAs("bruno"); });           // another person in this tab
    render(<Outbox send={() => Promise.resolve()} />);
    expect(screen.queryByText(/see you at 6/)).toBeNull();
  });

  it("never sends what came back by itself, not even back online: only on Try again (WA-2)", async () => {
    render(<Outbox send={() => Promise.reject(new TypeError("Failed to fetch"))} />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(/not sent/);
    cleanup();
    act(() => dropOutboxes());
    const working = vi.fn(() => Promise.resolve());
    render(<Outbox send={working} />);
    act(() => { window.dispatchEvent(new Event("online")); });
    await new Promise((done) => setTimeout(done, 20));
    expect(working).not.toHaveBeenCalled();
    expect(screen.getByText(/see you at 6 not sent/)).toBeTruthy();
  });

  it("drops stored messages of a shape it doesn't read, rather than break the place", () => {
    sessionStorage.setItem("clubroom:u:ana:outbox.v1.channel:7", JSON.stringify([
      { nonce: "n1", createdAt: "2026-12-15T10:00:00Z", payload: { text: "old shape" } },
      { nonce: 7 },
      { nonce: "n2", createdAt: "2026-12-15T10:01:00Z", payload: "still readable" },
    ]));
    render(<Outbox send={() => Promise.resolve()} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(1);            // only the one of a shape it reads
    expect(screen.getByText(/still readable not sent/)).toBeTruthy();
  });
});
