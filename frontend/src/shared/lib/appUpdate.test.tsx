import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ErrorView } from "@/app/ErrorView";
import { TestRouter } from "@/shared/navigation/testing";
import { UpdateBar } from "@/shared/ui/UpdateBar";
import { isStaleCodeError, noteServerVersion, noteStaleCode, resetAppUpdate } from "./appUpdate";

afterEach(() => {
  cleanup();
  act(resetAppUpdate);
});

describe("the update bar (UP-1, EF-4)", () => {
  it("stays away while the server's version is the same, missing, or this is a development build", () => {
    render(<UpdateBar />);
    act(() => {
      noteServerVersion("v1.5.0", "v1.5.0");
      noteServerVersion("1.5.0", "v1.5.0");
      noteServerVersion(null, "v1.5.0");                    // the backend doesn't send it yet
      noteServerVersion("v1.6.0", "");                      // development and tests
      noteServerVersion("v1.6.0", "local");
    });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says Clubroom was updated, with Reload, and a minor release can be hidden", () => {
    render(<UpdateBar />);
    act(() => noteServerVersion("v1.5.1", "v1.5.0"));
    expect(screen.getByRole("status").textContent).toContain("Clubroom was updated. Reload to get the new version.");
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide until the next page load" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("can't be hidden while the server is a major version ahead", () => {
    render(<UpdateBar />);
    act(() => noteServerVersion("v2.0.0", "v1.5.0"));
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Hide until the next page load" })).toBeNull();
  });

  it("comes up when a page's code file is gone", () => {
    render(<UpdateBar />);
    act(noteStaleCode);
    expect(screen.getByRole("status").textContent).toContain("Clubroom was updated.");
  });
});

describe("a page whose code file is gone (UP-1)", () => {
  it("is recognised in Vite's, Next's and the browsers' words", () => {
    expect(isStaleCodeError(new TypeError("Failed to fetch dynamically imported module: https://x/assets/Page-abc.js"))).toBe(true);
    expect(isStaleCodeError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isStaleCodeError(Object.assign(new Error("Loading chunk 123 failed."), { name: "ChunkLoadError" }))).toBe(true);
    expect(isStaleCodeError(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(isStaleCodeError("nope")).toBe(false);
  });

  it("says Clubroom was updated, with Reload, instead of something went wrong", () => {
    render(<TestRouter><ErrorView error={new TypeError("Failed to fetch dynamically imported module: /assets/x.js")} onRetry={() => {}} /></TestRouter>);
    expect(screen.getByText("Clubroom was updated.")).toBeTruthy();
    expect(screen.getByText("Reload to get the new version.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(screen.queryByText(/Something went wrong/)).toBeNull();
  });
});
