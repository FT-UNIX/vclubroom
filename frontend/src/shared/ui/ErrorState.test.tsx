import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithRouter } from "@/shared/navigation/testing";
import { ErrorState } from "./ErrorState";

afterEach(cleanup);

describe("ErrorState (E57-S02)", () => {
  it("says what failed and retries", () => {
    const retry = vi.fn();
    renderWithRouter(<ErrorState what="the posts" onRetry={retry} />);
    expect(screen.getByRole("alert").textContent).toContain("Couldn't load the posts");
    expect(screen.queryByRole("link", { name: "Tell us about it" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalled();
    // HR-6: still failing after a Try again, so trying more won't fix it (no account in the cache: Can't log in)
    expect(screen.getByRole("link", { name: "Tell us about it" }).getAttribute("href")).toBe("/cant-log-in?what=OTHER");
  });

  it("is a single line inside a section", () => {
    render(<ErrorState compact what="your clubs" onRetry={() => {}} retrying />);
    expect(screen.getByRole("alert").textContent).toContain("Couldn't load your clubs.");
    expect(screen.getByRole("button", { name: "Trying again…" }).hasAttribute("disabled")).toBe(true);
  });
});
