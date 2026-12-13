import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestRouter } from "@/shared/navigation/testing";
import { NoResults } from "./NoResults";

afterEach(cleanup);

describe("NoResults (QS-1, #1181)", () => {
  it("names the search, clears it, and offers the wider one", () => {
    const onClear = vi.fn();
    render(<TestRouter><NoResults query=" ana " onClear={onClear} wider={{ label: "Search everyone for “ana”", to: "/people/discover?q=ana" }} /></TestRouter>);
    expect(screen.getByRole("status").textContent).toContain("Nothing matches “ana”.");
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(onClear).toHaveBeenCalledOnce();
    expect(screen.getByRole("link", { name: "Search everyone for “ana”" }).getAttribute("href")).toBe("/people/discover?q=ana");
  });

  it("speaks of filters when there are no words", () => {
    render(<TestRouter><NoResults onClear={() => {}} /></TestRouter>);
    expect(screen.getByText("Nothing matches these filters.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeTruthy();
  });
});
