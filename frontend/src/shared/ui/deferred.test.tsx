import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Menus and dialogs load their code on first use (E43-S15). The test setup preloads it for every other test; here each
 * test gets fresh modules, so the code isn't there until the component asks for it.
 */
let menu: typeof import("./dropdown-menu");
let dialog: typeof import("./dialog");
let select: typeof import("./select");

beforeEach(async () => {
  vi.resetModules();
  menu = await import("./dropdown-menu");
  dialog = await import("./dialog");
  select = await import("./select");
});

afterEach(cleanup);

/**
 * Clicks, and waits for the code the click asks for. In the browser the swap happens when it arrives; under act, React
 * resumes the suspended swap only inside the act that started it.
 */
const clickAndLoad = (element: HTMLElement, load: () => Promise<void>) => act(async () => {
  fireEvent.click(element);
  await load();
});

describe("a deferred menu (E43-S15)", () => {
  it("draws a plain trigger with the real one's name and ARIA, renders no content, and opens the real menu on click", async () => {
    const { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } = menu;
    const onSelect = vi.fn();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger aria-label="More for Ana" className="size-9">…</DropdownMenuTrigger>
        <DropdownMenuContent><DropdownMenuItem onClick={onSelect}>Block Ana</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu>,
    );

    const trigger = screen.getByRole("button", { name: "More for Ana" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.className).toContain("size-9");
    expect(screen.queryByRole("menuitem")).toBeNull();                 // nothing of the menu before it's used

    await clickAndLoad(trigger, menu.loadDropdownMenu);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Block Ana" }));
    expect(onSelect).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "More for Ana" })).toBeTruthy();   // the real trigger, same name
  });

  it("gives a `render` element the trigger's props, as Base UI does", () => {
    const { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent } = menu;
    render(
      <DropdownMenu>
        <DropdownMenuTrigger render={<a href="#more" aria-label="Post actions" className="ghost" />}>…</DropdownMenuTrigger>
        <DropdownMenuContent />
      </DropdownMenu>,
    );
    const trigger = screen.getByRole("link", { name: "Post actions" });
    expect(trigger.className).toBe("ghost");
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
  });

  it("asks a controlled menu's owner to open it", async () => {
    const { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } = menu;
    function Controlled() {
      const [open, setOpen] = useState(false);
      return (
        <DropdownMenu open={open} onOpenChange={setOpen}>
          <DropdownMenuTrigger aria-label="More actions">…</DropdownMenuTrigger>
          <DropdownMenuContent><DropdownMenuItem>Copy text</DropdownMenuItem></DropdownMenuContent>
        </DropdownMenu>
      );
    }
    render(<Controlled />);
    await clickAndLoad(screen.getByRole("button", { name: "More actions" }), menu.loadDropdownMenu);
    expect(await screen.findByRole("menuitem", { name: "Copy text" })).toBeTruthy();
  });
});

describe("a deferred dialog (E43-S15)", () => {
  it("renders nothing while it has never opened, and the real dialog once it does", async () => {
    const { Dialog, DialogContent, DialogTitle } = dialog;
    function Page() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Report</button>
          <Dialog open={open} onOpenChange={setOpen}><DialogContent><DialogTitle>Report this post</DialogTitle></DialogContent></Dialog>
        </>
      );
    }
    render(<Page />);
    expect(screen.queryByRole("dialog")).toBeNull();
    await clickAndLoad(screen.getByRole("button", { name: "Report" }), dialog.loadDialog);
    expect(await screen.findByRole("dialog", { name: "Report this post" })).toBeTruthy();
  });

  it("draws a DialogTrigger as a plain button that opens it", async () => {
    const { Dialog, DialogTrigger, DialogContent, DialogTitle } = dialog;
    render(<Dialog><DialogTrigger>Subscribe</DialogTrigger><DialogContent><DialogTitle>Calendar link</DialogTitle></DialogContent></Dialog>);
    const trigger = screen.getByRole("button", { name: "Subscribe" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    await clickAndLoad(trigger, dialog.loadDialog);
    expect(await screen.findByRole("dialog", { name: "Calendar link" })).toBeTruthy();
  });
});

describe("a deferred select (E43-S15)", () => {
  const options = [{ value: "", label: "Every topic" }, { value: "chess", label: "Chess" }] as const;

  it("shows the chosen label in a combobox before its code is here, and opens the real list on click", async () => {
    const { ChoiceSelect } = select;
    const onValueChange = vi.fn();
    render(<ChoiceSelect value="chess" onValueChange={onValueChange} options={options} aria-label="Topic" />);
    const trigger = screen.getByRole("combobox", { name: "Topic" });
    expect(trigger.textContent).toBe("Chess");
    expect(trigger.getAttribute("aria-haspopup")).toBe("listbox");
    expect(screen.queryByRole("listbox")).toBeNull();

    await clickAndLoad(trigger, select.loadSelect);
    // Base UI picks an option on pointer-up, which a bare click() doesn't send: a real mouse press (as CreateClubWizard's test)
    const option = await screen.findByRole("option", { name: "Every topic" });
    for (const event of ["pointerDown", "mouseDown", "pointerUp", "mouseUp", "click"] as const) {
      fireEvent[event](option, { pointerType: "mouse", button: 0 });
    }
    expect(onValueChange).toHaveBeenCalledWith("");
  });

  it("shows the placeholder, marked as one, when nothing is chosen", () => {
    const { ChoiceSelect } = select;
    render(<ChoiceSelect value="" onValueChange={() => {}} options={[{ value: "chess", label: "Chess" }]} placeholder="Choose a topic" aria-label="Topic" />);
    const trigger = screen.getByRole("combobox", { name: "Topic" });
    expect(trigger.textContent).toBe("Choose a topic");
    expect(trigger.hasAttribute("data-placeholder")).toBe(true);
  });
});
