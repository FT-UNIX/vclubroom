import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorPage } from "./ErrorPage";

function Broken(): never {
  throw new Error("boom");
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ErrorPage", () => {
  it("offers to try again, not only to go home", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);   // React logs the thrown error
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    render(<RouterProvider router={createMemoryRouter([{ path: "/", element: <Broken />, errorElement: <ErrorPage /> }])} />);

    expect(await screen.findByText("Something went wrong on our side.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Status" }).getAttribute("href")).toBe("/status");
    expect(screen.queryByText(/Error ID/)).toBeNull();          // only the server has one to give
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reload).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
