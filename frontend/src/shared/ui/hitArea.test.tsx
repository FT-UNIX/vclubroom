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
    // #1814: on any touch screen the rows part by 16 px, the boxes (8 px above and below a 28 px chip) never meeting
    const group = screen.getByRole("group", { name: "Reactions" }).className.split(" ");
    expect(group).toEqual(expect.arrayContaining(["any-pointer-coarse:gap-x-3", "any-pointer-coarse:gap-y-4", "any-pointer-coarse:py-2"]));
  });
});

describe("touch boxes on any touch screen (#1814)", () => {
  it("are any-pointer, so a touch laptop gets them too, while visible sizes stay with the phone's pointer", async () => {
    expect(HIT_AREA_44).not.toMatch(/(^|\s)pointer-coarse:/);
    expect(HIT_AREA_44).toContain("any-pointer-coarse:after:h-11");
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const source = (file: string) => readFileSync(resolve(__dirname, file), "utf8");
    expect(source("checkbox.tsx")).toContain("any-pointer-coarse:after:-inset-[14px]");
    expect(source("switch.tsx")).toContain("any-pointer-coarse:after:-inset-y-[14px]");
    // the gaps that keep two boxes apart follow them: the top bar's bell and account
    expect(source("../../app/layouts/AppLayout.tsx")).toContain("any-pointer-coarse:gap-2");
  });
});
