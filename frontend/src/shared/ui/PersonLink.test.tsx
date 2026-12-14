import { cleanup, render, screen } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it } from "vitest";
import { PersonLink } from "./PersonLink";

afterEach(cleanup);

describe("PersonLink", () => {
  it("links a name to the profile, named as it shows, with Profile as its description (E1233-5)", () => {
    render(<TestRouter><PersonLink login="ada" name="Ada Lopes" /></TestRouter>);
    const link = screen.getByRole("link", { name: "Ada Lopes" });
    expect(link.getAttribute("href")).toBe("/u/ada");
    expect(link.getAttribute("aria-description")).toBe("Profile");
    expect(link.querySelector("bdi")?.textContent).toBe("Ada Lopes");                 // PT-8: its own direction
  });

  it("is plain text without a login", () => {
    render(<TestRouter><PersonLink name="Deleted account" /></TestRouter>);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Deleted account")).toBeTruthy();
  });
});
