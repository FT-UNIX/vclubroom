import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { noteStaleCode, resetAppUpdate } from "@/shared/lib/appUpdate";
import { setUpdateBarImportForTests, UpdateBar } from "./UpdateBar";

afterEach(() => {
  cleanup();
  act(resetAppUpdate);
  vi.restoreAllMocks();
});

describe("the update bar when its own file is gone (#1696)", () => {
  it("still shows, plain, with Reload, instead of the app's error page", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});          // React reports the caught failure
    setUpdateBarImportForTests(() => Promise.reject(new TypeError("Failed to fetch dynamically imported module: /assets/UpdateBarView-old.js")));
    render(<UpdateBar />);
    act(() => noteStaleCode());
    const reload = await screen.findByRole("button", { name: "Reload" });
    expect(reload).toBeTruthy();
    expect(screen.getByText("Clubroom was updated. Reload to get the new version.", { selector: "span" })).toBeTruthy();
  });

  it("shows the plain bar at once while the real one loads", () => {
    setUpdateBarImportForTests(() => new Promise(() => {}));
    render(<UpdateBar />);
    act(() => noteStaleCode());
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
  });
});
