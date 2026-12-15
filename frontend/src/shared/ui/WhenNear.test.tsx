import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WhenNear } from "./WhenNear";

let seen: ((entries: { isIntersecting: boolean }[]) => void) | null = null;
class FakeObserver {
  constructor(callback: (entries: { isIntersecting: boolean }[]) => void) { seen = callback; }
  observe() {}
  disconnect() {}
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); seen = null; });

describe("WhenNear (#1691)", () => {
  it("holds the place until the part comes into view", () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    render(<WhenNear placeholder={<p>placeholder</p>}><p>Links</p></WhenNear>);
    expect(screen.getByText("placeholder")).toBeTruthy();
    act(() => seen?.([{ isIntersecting: false }]));
    expect(screen.queryByText("Links")).toBeNull();
    act(() => seen?.([{ isIntersecting: true }]));
    expect(screen.getByText("Links")).toBeTruthy();
  });

  it("comes at the first key, so Tab can reach it", () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    render(<WhenNear placeholder={<p>placeholder</p>}><p>Links</p></WhenNear>);
    fireEvent.keyDown(window, { key: "Tab" });
    expect(screen.getByText("Links")).toBeTruthy();
  });
});
