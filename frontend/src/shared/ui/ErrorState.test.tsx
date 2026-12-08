import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorState } from "./ErrorState";

afterEach(cleanup);

describe("ErrorState (E57-S02)", () => {
  it("says what failed and retries", () => {
    const retry = vi.fn();
    render(<ErrorState what="the posts" onRetry={retry} />);
    expect(screen.getByRole("alert").textContent).toContain("Couldn't load the posts");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalled();
  });

  it("is a single line inside a section", () => {
    render(<ErrorState compact what="your clubs" onRetry={() => {}} retrying />);
    expect(screen.getByRole("alert").textContent).toContain("Couldn't load your clubs.");
    expect(screen.getByRole("button", { name: "Trying again…" }).hasAttribute("disabled")).toBe(true);
  });
});
