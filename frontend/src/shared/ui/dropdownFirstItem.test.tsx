import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./dropdown-menu";

afterEach(cleanup);

function Menu() {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="More actions">…</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem>Copy text</DropdownMenuItem>
        <DropdownMenuItem>Delete</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

describe("a menu opened with Enter starts on its first item (FV-6, #1742)", () => {
  it("highlights the first item for Enter, both on first use and once loaded", async () => {
    render(<Menu />);
    fireEvent.click(screen.getByRole("button", { name: "More actions" }), { detail: 0 });   // Enter: a click with no pointer
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Copy text"));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "More actions" }), { detail: 0 });   // the real trigger now
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Copy text"));
  });

  it("opens on Space's keydown on first use, starting on the first item, with no keyup click needed (FV6-1)", async () => {
    render(<Menu />);
    const trigger = screen.getByRole("button", { name: "More actions" });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: " " });                                   // no keyup, no click: as when one is lost
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Copy text"));
  });

  it("leaves a pointer's open on the menu, with nothing highlighted", async () => {
    render(<Menu />);
    fireEvent.click(screen.getByRole("button", { name: "More actions" }), { detail: 1 });
    const menu = await screen.findByRole("menu");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(menu.querySelector("[data-highlighted]")).toBeNull();
  });
});
