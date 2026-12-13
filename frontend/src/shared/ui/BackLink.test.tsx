import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestRouter } from "@/shared/navigation/testing";
import { recordPath } from "@/shared/lib/previousPath";
import { BackLink } from "./BackLink";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("BackLink (PK-4, #1176)", () => {
  it("goes back in history after a Clubroom page, and to the parent on a fresh load", () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
    render(<TestRouter><BackLink to="/community">Community</BackLink></TestRouter>);
    const link = screen.getByRole("link", { name: "Community" });
    expect(link.getAttribute("href")).toBe("/community");

    recordPath("/community");
    recordPath("/community/p1");
    expect(fireEvent.click(link)).toBe(false);                              // prevented: history.back instead
    expect(back).toHaveBeenCalledOnce();
    fireEvent.click(link, { metaKey: true });                               // a new tab keeps the link
    expect(back).toHaveBeenCalledOnce();
  });
});
