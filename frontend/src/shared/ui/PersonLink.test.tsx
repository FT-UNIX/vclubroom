import { cleanup, render, screen } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it } from "vitest";
import { PersonLink } from "./PersonLink";

afterEach(cleanup);

describe("PersonLink", () => {
  it("links a name to the profile, named for screen readers", () => {
    render(<TestRouter><PersonLink login="ada" name="Ada Lopes" /></TestRouter>);
    const link = screen.getByRole("link", { name: "Profile of Ada Lopes" });
    expect(link.getAttribute("href")).toBe("/u/ada");
    expect(link.textContent).toBe("Ada Lopes");
  });

  it("is plain text without a login", () => {
    render(<TestRouter><PersonLink name="Unknown user" /></TestRouter>);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Unknown user")).toBeTruthy();
  });
});
