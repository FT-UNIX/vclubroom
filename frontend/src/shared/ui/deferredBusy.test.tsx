import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, setMenuImportForTests } from "./dropdown-menu";
import { LIGHT_BUSY_AFTER_MS } from "./lightTrigger";

/** The real menu's code, held back until `arrive` (a slow connection). */
function slowMenu() {
  let arrive = () => {};
  const loaded = new Promise<void>((done) => { arrive = done; });
  setMenuImportForTests(() => loaded.then(() => import("./dropdown-menu-real")));
  return () => act(async () => { arrive(); await loaded; await new Promise((done) => setTimeout(done, 0)); });
}

function Menu() {
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger>Category</DropdownMenuTrigger>
        <DropdownMenuContent><DropdownMenuItem>Tech</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu>
      <button type="button">Elsewhere</button>
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setMenuImportForTests(() => import("./dropdown-menu-real"));
});

describe("a menu pressed while its code loads (SM-2, SM-3, SG-3, #1697)", () => {
  it("says it's busy once the wait passes 300 ms, and opens when the code is here", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const arrive = slowMenu();
    render(<Menu />);
    const trigger = screen.getByRole("button", { name: "Category" });
    trigger.focus();
    await act(async () => { fireEvent.click(trigger); });
    const now = () => screen.getByRole("button", { name: "Category" });
    await act(async () => { vi.advanceTimersByTime(LIGHT_BUSY_AFTER_MS - 50); });
    expect(now().getAttribute("aria-busy")).toBeNull();                 // a quick load shows nothing
    await act(async () => { vi.advanceTimersByTime(100); });
    expect(now().getAttribute("aria-busy")).toBe("true");
    expect(now().hasAttribute("data-light-busy")).toBe(true);
    expect(now()).toBe(trigger);                                         // the same trigger, with focus, all along
    vi.useRealTimers();
    await arrive();
    expect(await screen.findByRole("menuitem", { name: "Tech" })).toBeTruthy();
  });

  it("stays closed, and leaves focus where it went, when focus moved on while it loaded", async () => {
    const arrive = slowMenu();
    render(<Menu />);
    const trigger = screen.getByRole("button", { name: "Category" });
    trigger.focus();
    fireEvent.click(trigger);
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    act(() => elsewhere.focus());
    await arrive();
    expect(screen.queryByRole("menuitem", { name: "Tech" })).toBeNull();
    expect(document.activeElement).toBe(elsewhere);
  });
});
