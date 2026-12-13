import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UpdateBar } from "@/shared/ui/UpdateBar";
import { isMajorAhead, noteServerVersion, resetAppUpdateForTests } from "./appUpdate";

beforeEach(() => {
  const meta = document.createElement("meta");
  meta.name = "clubroom-version";
  meta.content = "v1.5.0";
  document.head.append(meta);
});
afterEach(() => {
  cleanup();
  document.head.querySelector('meta[name="clubroom-version"]')?.remove();
  act(() => resetAppUpdateForTests());
});

describe("the update bar (UP-1, #1359)", () => {
  it("stays away while the API runs the page's own release, or says none", () => {
    render(<UpdateBar />);
    act(() => { noteServerVersion("v1.5.0"); noteServerVersion(null); });
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("asks for a reload after a minor update, and × hides it for this page load", () => {
    render(<UpdateBar />);
    act(() => noteServerVersion("v1.5.1"));
    expect(screen.getByRole("status").textContent).toContain("Clubroom was updated. Reload to get the new version.");
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.getByRole("status").textContent).toBe("");
    act(() => noteServerVersion("v1.5.1"));                       // the same update again: still hidden
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("can't be dismissed when the API is a major version ahead", () => {
    render(<UpdateBar />);
    act(() => noteServerVersion("v2.0.0"));
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  it("compares majors only when both sides are releases", () => {
    expect(isMajorAhead("v1.5.0", "v2.0.0")).toBe(true);
    expect(isMajorAhead("v1.5.0", "v1.9.9")).toBe(false);
    expect(isMajorAhead("local", "v2.0.0")).toBe(false);
  });
});
