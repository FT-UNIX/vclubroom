import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appUpdateState, resetAppUpdate } from "@/shared/lib/appUpdate";
import { Comments, setCommentsImportForTests } from "./LazyComments";

const post = { id: "p1" };
const Loaded = () => <p>the comments</p>;

afterEach(() => {
  cleanup();
  act(resetAppUpdate);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a post's comments, loaded when opened (the size budget)", () => {
  it("shows a skeleton that's said politely, never as an alert, while they load", () => {
    vi.useFakeTimers();
    setCommentsImportForTests(() => new Promise(() => {}));
    render(<Comments post={post} />);
    act(() => { vi.advanceTimersByTime(600); });
    expect(screen.getByRole("status").textContent).toBe("Loading the comments…");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says it couldn't open them, with Try again, which loads them (#1431's words)", async () => {
    const load = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue({ Comments: Loaded });
    setCommentsImportForTests(load);
    render(<Comments post={post} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't open the comments. Check your connection and try again.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("the comments")).toBeTruthy();
  });

  it("after a deploy, says Clubroom was updated, with Reload", async () => {
    setCommentsImportForTests(() => Promise.reject(new TypeError("Failed to fetch dynamically imported module: /assets/Comments-abc.js")));
    render(<Comments post={post} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Clubroom was updated. Reload to see the comments.");
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(appUpdateState().behind).toBe(true);
  });
});
