import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "./button";
import { HIT_AREA_44 } from "./hitArea";
import { ReactionBar } from "./ReactionBar";

afterEach(cleanup);

// jsdom has no layout: this pins the contract (the 44 px ::after on touch, and the visible size kept). The geometry,
// elementFromPoint at the edges of the 44 px box, is checked in a browser at 390 px with touch emulation.
const hit = HIT_AREA_44.split(" ");

describe("44 px hit areas on touch (E57-S04)", () => {
  it("xs and icon-xs buttons keep their size and get the hit area", () => {
    render(<><Button size="xs">Small</Button><Button size="icon-xs" aria-label="Remove">x</Button></>);
    for (const name of ["Small", "Remove"]) {
      const classes = screen.getByRole("button", { name }).className.split(" ");
      expect(classes).toEqual(expect.arrayContaining(hit));
      expect(classes.some((c) => /^pointer-coarse:(h|size)-11$/.test(c))).toBe(false);
    }
  });

  it("sm and icon buttons grow instead: they're primary tap targets", () => {
    render(<><Button size="sm">Save</Button><Button size="icon-sm" aria-label="Add">+</Button></>);
    expect(screen.getByRole("button", { name: "Save" }).className).toContain("pointer-coarse:h-11");
    expect(screen.getByRole("button", { name: "Add" }).className).toContain("pointer-coarse:size-11");
  });

  it("reaction chips and the add button keep their pill look, with room between their boxes", () => {
    render(<ReactionBar counts={{ "👍": 3, "🎉": 1 }} mine={[]} onToggle={() => {}} />);
    for (const button of [screen.getByRole("button", { name: "👍 3" }), screen.getByRole("button", { name: "Add a reaction" })]) {
      expect(button.className.split(" ")).toEqual(expect.arrayContaining(hit));
    }
    expect(screen.getByRole("group", { name: "Reactions" }).className).toContain("pointer-coarse:gap-3");
  });
});
