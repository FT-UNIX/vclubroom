import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithRouter } from "@/shared/navigation/testing";
import { ErrorView } from "./ErrorView";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ErrorView", () => {
  it("gives the error's ID, which people can copy into a ticket", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const onRetry = vi.fn();
    renderWithRouter(<ErrorView errorId="7f3a91" onRetry={onRetry} />);

    expect(screen.getByText("7f3a91")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy error ID" })));
    expect(writeText).toHaveBeenCalledWith("7f3a91");
    expect(screen.getByRole("status").textContent).toBe("Copied.");

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalled();
  });

  it("after a deploy took the page's code away, says Clubroom was updated, with Reload (UP-1, #1359)", () => {
    const gone = new TypeError("Failed to fetch dynamically imported module: https://clubroom.ft-unix.club/assets/ClubPage-x1.js");
    renderWithRouter(<ErrorView error={gone} onRetry={vi.fn()} />);
    expect(screen.getByText("Clubroom was updated.")).toBeTruthy();
    expect(screen.getByText("Reload to get the new version.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(screen.queryByText("Something went wrong on our side.")).toBeNull();
  });
});
