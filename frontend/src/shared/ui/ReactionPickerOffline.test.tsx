import { Component, type ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReactionPicker } from "./ReactionPicker";

vi.mock("@/shared/lib/appUpdate", async (actual) => ({ ...(await actual<object>()), whyLoadFailed: vi.fn(async () => "offline") }));
// the full set's file didn't come (as React.lazy throws it where the part renders)
const tried = vi.hoisted(() => vi.fn());
vi.mock("emoji-picker-react", () => ({
  default: () => { tried(); throw new TypeError("Failed to fetch dynamically imported module: /assets/emoji-picker.js"); },
}));

class PageBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null };
  static getDerivedStateFromError(error: unknown) { return { error }; }
  render() { return this.state.error ? <p>The chat's error page</p> : this.props.children; }
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function failedFullSet() {
  render(<PageBoundary><ReactionPicker write onPick={() => {}} onClose={() => {}} /></PageBoundary>);
  // act: React's work after the part resolves runs only inside it in tests
  for (let i = 0; i < 20 && !tried.mock.calls.length; i++) await act(() => new Promise((done) => setTimeout(done, 50)));
  await act(() => new Promise((done) => setTimeout(done, 50)));
  expect(screen.queryByText("The chat's error page")).toBeNull();
  expect(screen.getByRole("toolbar", { name: "Quick emoji" })).toBeTruthy();       // the picker stays, quick picks and all
}

describe("the emoji picker's full set, when its file can't load (EF-4d+, #1753)", () => {
  it("says so in place of the full set, with Try again", async () => {
    await failedFullSet();
    expect(screen.getByText("Couldn't load all emoji.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Try again/ })).toBeTruthy();
  });

  it("offline, says all emoji load when you're back", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await failedFullSet();
    expect(screen.getByText("You're offline. All emoji load when you're back.")).toBeTruthy();
  });
});
