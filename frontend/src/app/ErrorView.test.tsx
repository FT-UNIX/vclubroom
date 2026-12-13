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

  it("offers Tell us about it (HR-6)", () => {
    renderWithRouter(<ErrorView errorId="7f3a91" onRetry={() => {}} />);
    expect(screen.getByRole("link", { name: "Tell us about it" }).getAttribute("href")).toBe("/cant-log-in?what=OTHER");   // no account in the cache
  });
});
