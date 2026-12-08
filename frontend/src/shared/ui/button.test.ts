import { describe, expect, it } from "vitest";
import { buttonVariants } from "./button";

describe("buttonVariants (#627)", () => {
  it("gives a link styled as an outline button its border colour, not the base's transparent one", () => {
    const classes = buttonVariants({ variant: "outline" }).split(" ");
    expect(classes).toContain("border-input");
    expect(classes).not.toContain("border-transparent");
    expect(classes).toContain("border");                                     // the border itself stays
  });

  it("keeps the transparent border on variants without one, and lets a caller's classes win", () => {
    expect(buttonVariants().split(" ")).toContain("border-transparent");
    expect(buttonVariants({ variant: "outline", className: "border-destructive" }).split(" ")).not.toContain("border-input");
  });
});
