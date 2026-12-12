import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { forgetPeopleMovedHint } from "@/shared/lib/peopleMovedHint";
import { TestRouter } from "@/shared/navigation/testing";
import { PeopleMovedHint } from "./PeopleMovedHint";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const show = () => render(<TestRouter><PeopleMovedHint /></TestRouter>);

describe("PeopleMovedHint (PM-7, E59-S11)", () => {
  it("says People moved, links it, and goes for good when dismissed", () => {
    localStorage.setItem("people-moved-hint", String(Date.now()));
    show();
    expect(screen.getByText(/People is now in Messages\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open People" }).getAttribute("href")).toBe("/people");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/People is now in Messages\./)).toBeNull();
    cleanup();
    show();
    expect(screen.queryByText(/People is now in Messages\./)).toBeNull();
  });

  it("goes for good once its Open People is followed", () => {
    localStorage.setItem("people-moved-hint", String(Date.now()));
    show();
    fireEvent.click(screen.getByRole("link", { name: "Open People" }));
    expect(localStorage.getItem("people-moved-hint")).toBe("done");
  });

  it("shows only to whoever had the hint started, for 14 days, and goes when People opens from Messages", () => {
    show();
    expect(screen.queryByText(/People is now in Messages\./)).toBeNull();
    cleanup();
    localStorage.setItem("people-moved-hint", String(Date.now() - 15 * 24 * 60 * 60 * 1000));
    show();
    expect(screen.queryByText(/People is now in Messages\./)).toBeNull();
    cleanup();
    localStorage.setItem("people-moved-hint", String(Date.now() - 13 * 24 * 60 * 60 * 1000));
    show();
    expect(screen.getByText(/People is now in Messages\./)).toBeTruthy();
    act(() => forgetPeopleMovedHint());
    expect(screen.queryByText(/People is now in Messages\./)).toBeNull();
  });
});
