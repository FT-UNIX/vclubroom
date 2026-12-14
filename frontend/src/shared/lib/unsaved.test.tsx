import { act, cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { hasUnsaved, keepUnsavedForLogin, registerDirtyCheck, resetUnsaved, settleKeptForms, useUnsaved } from "./unsaved";

vi.mock("sonner", () => ({ toast: { info: vi.fn() } }));

function Bio({ start = "" }: { start?: string }) {
  const [bio, setBio] = useState(start);
  useUnsaved("bio", bio !== "", { snapshot: () => bio, restore: (value) => setBio(String(value)) });
  return <p>bio: {bio}</p>;
}

afterEach(() => {
  cleanup();
  act(resetUnsaved);
  vi.clearAllMocks();
});

describe("what's typed survives logging back in (EF-1c, #1582)", () => {
  it("knows when a form or a leave guard has changes", () => {
    render(<Bio />);
    expect(hasUnsaved()).toBe(false);
    const stop = registerDirtyCheck(() => true);
    expect(hasUnsaved()).toBe(true);
    stop();
    cleanup();
    render(<Bio start="I like chess" />);
    expect(hasUnsaved()).toBe(true);
  });

  it("gives the kept form back to the same person after the full load, and says so", () => {
    render(<Bio start="I like chess" />);
    keepUnsavedForLogin("ada");
    cleanup();                                                        // the full load to Log in and back
    render(<Bio />);
    act(() => settleKeptForms("ada"));
    expect(screen.getByText("bio: I like chess")).toBeTruthy();
    expect(toast.info).toHaveBeenCalledWith("We kept what you typed before your session ended.");
  });

  it("never gives it to someone else, and forgets it", () => {
    render(<Bio start="I like chess" />);
    keepUnsavedForLogin("ada");
    cleanup();
    render(<Bio />);
    act(() => settleKeptForms("rui"));
    expect(screen.getByText("bio:")).toBeTruthy();
    expect(sessionStorage.getItem("clubroom:kept-forms")).toBeNull();
  });
});
