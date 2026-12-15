import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorView } from "@/app/ErrorView";
import { TestRouter } from "@/shared/navigation/testing";
import { UpdateBar } from "@/shared/ui/UpdateBar";
import { isStaleCodeError, noteServerVersion, RELOADED_FOR_MS, noteStaleCode, resetAppUpdate } from "./appUpdate";
import { useHoldsUnsentFiles } from "./useAppUpdate";

afterEach(() => {
  cleanup();
  act(resetAppUpdate);
});


/**
 * #1709: the bar loads on first use (#482), and a plain stand-in with its own Reload shows meanwhile (#1696). Waiting
 * for any Reload could catch the stand-in, and the next line (Dismiss…) failed under load: wait for the real bar's.
 */
const realReload = () => waitFor(() => {
  const reload = screen.getByRole("button", { name: "Reload" });
  expect(reload.getAttribute("data-slot")).toBe("button");
  return reload;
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
      noteServerVersion("v1.6.0", "dev");
    });
    expect(screen.getByRole("status").textContent).toBe("");             // the region is there, and says nothing
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
  });

  it("says a rolled-back server went back, never that Clubroom was updated (FP-3, #1611)", async () => {
    render(<UpdateBar />);
    act(() => noteServerVersion("v1.4.9", "v1.5.0"));
    expect(screen.getByRole("status").textContent).toMatch(/^Clubroom went back to its previous version for now\. Reload to carry on\./);
    expect(screen.getByRole("status").textContent).not.toContain("was updated");
    expect(await realReload()).toBeTruthy();
  });

  it("isn't offered again for a release this tab already reloaded for (an old cached file can't keep it up)", async () => {
    sessionStorage.setItem("clubroom:reloaded-for", JSON.stringify({ version: "1.5.1", at: Date.now() }));
    render(<UpdateBar />);
    act(() => noteServerVersion("v1.5.1", "v1.5.0"));
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
    act(() => noteServerVersion("v1.5.2", "v1.5.0"));                    // a newer one still is
    expect(await realReload()).toBeTruthy();   // the bar loads on first use (#482)
    sessionStorage.clear();
  });

  it("offers it again once that Reload is a while back, so one in the middle of a deploy can't silence the bar", async () => {
    sessionStorage.setItem("clubroom:reloaded-for", JSON.stringify({ version: "1.5.1", at: Date.now() - RELOADED_FOR_MS }));
    render(<UpdateBar />);
    act(() => noteServerVersion("v1.5.1", "v1.5.0"));
    expect(await realReload()).toBeTruthy();   // the bar loads on first use (#482)
    expect(sessionStorage.getItem("clubroom:reloaded-for")).toBeNull();
  });

  it("says unsent text will be lost when drafts can't be kept", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("off"); });
    render(<UpdateBar />);
    act(() => noteServerVersion("v1.5.1", "v1.5.0"));
    expect(screen.getByRole("status").textContent).toBe("Clubroom was updated. Reload to get the new version. Anything you haven't sent will be lost.");
    setItem.mockRestore();
  });

  it("says Clubroom was updated, with Reload, and a minor release can be hidden", async () => {
    render(<UpdateBar />);
    act(() => noteServerVersion("v1.5.1", "v1.5.0"));
    expect(screen.getByRole("status").textContent).toContain("Clubroom was updated. Reload to get the new version.");
    expect(await realReload()).toBeTruthy();   // the bar loads on first use (#482)
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("adds that unsent files need adding again only while a composer holds one", () => {
    function Composer({ holding }: { holding: boolean }) { useHoldsUnsentFiles(holding); return null; }
    const { rerender } = render(<><UpdateBar /><Composer holding={false} /></>);
    act(() => noteServerVersion("v1.5.1", "v1.5.0"));
    expect(screen.getByRole("status").textContent).not.toContain("Files you haven't sent");
    rerender(<><UpdateBar /><Composer holding /></>);
    expect(screen.getByRole("status").textContent).toContain("Reload to get the new version. Files you haven't sent will need adding again.");
    rerender(<><UpdateBar /><Composer holding={false} /></>);
    expect(screen.getByRole("status").textContent).not.toContain("Files you haven't sent");
  });

  it("can't be hidden while the server is a major version ahead", async () => {
    render(<UpdateBar />);
    act(() => noteServerVersion("v2.0.0", "v1.5.0"));
    expect(await realReload()).toBeTruthy();   // the bar loads on first use (#482)
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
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

  it("says Clubroom was updated, with Reload, instead of something went wrong", async () => {
    render(<TestRouter><ErrorView error={new TypeError("Failed to fetch dynamically imported module: /assets/x.js")} onRetry={() => {}} /></TestRouter>);
    expect(await screen.findByText("Clubroom was updated.")).toBeTruthy();   // a test build has no version: the words decide
    expect(screen.getByText("Reload to get the new version.")).toBeTruthy();
    expect(await realReload()).toBeTruthy();   // the bar loads on first use (#482)
    expect(screen.queryByText(/Something went wrong/)).toBeNull();
  });
});
