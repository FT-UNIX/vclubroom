import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clock, MediaGallery } from "./MediaGallery";
import { altFor, type MediaItem } from "./MediaView";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const pic = (n: number): MediaItem => ({ id: `m${n}`, kind: "IMAGE", url: `/files/p${n}.jpg`, name: `photo ${n}.jpg` });

afterEach(cleanup);

describe("MediaGallery (E62-S01)", () => {
  it("says a video is one, and whose (#1678)", () => {
    expect(altFor({ kind: "VIDEO" } as MediaItem, "Ana Silva")).toBe("Video from Ana Silva");
    expect(altFor({ kind: "IMAGE" } as MediaItem, "Ana Silva")).toBe("Picture from Ana Silva");
    expect(altFor({ kind: "VIDEO" } as MediaItem)).toBe("Video");
  });

  it("lays out by count: 4 tiles at most, the last saying how many more", () => {
    render(<MediaGallery media={[1, 2, 3, 4, 5, 6, 7].map(pic)} />);
    const tiles = within(screen.getByRole("group", { name: "7 attachments" })).getAllByRole("button");
    expect(tiles).toHaveLength(4);
    expect(tiles[3]!.getAttribute("aria-label")).toBe("Open picture 4 of 7, 3 more");
    expect(tiles[3]!.textContent).toBe("+3");
  });

  it("gives a lone picture its own shape before it loads when the size is known, a square when not (E62-S11)", () => {
    render(<MediaGallery media={[{ ...pic(1), width: 1200, height: 800 }]} />);
    const known = screen.getByRole("button", { name: /^Open picture 1 of 1/ });
    expect(known.style.aspectRatio).toBe("1.5 / 1");
    expect(known.style.width).toContain("1200px");                     // never upscaled past its own width
    cleanup();
    render(<MediaGallery media={[pic(2)]} />);
    expect(screen.getByRole("button", { name: /^Open picture 1 of 1/ }).style.aspectRatio).toBe("1 / 1");
  });

  it("keeps audio as a player under the gallery, not a tile", () => {
    const { container } = render(<MediaGallery media={[pic(1), { id: "a", kind: "AUDIO", url: "/files/a.mp3" }]} />);
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(container.querySelector("audio")).toBeTruthy();
  });

  it("opens the viewer at the tile, steps with the keys, hides Next at the end, and gives focus back on Esc", async () => {
    render(<MediaGallery media={[1, 2, 3, 4].map(pic)} />);
    const third = screen.getByRole("button", { name: "Open picture 3 of 4: Picture" });
    third.focus();
    fireEvent.click(third);
    const viewer = await screen.findByRole("dialog", { name: "Picture viewer" });
    expect(within(viewer).getByText("Picture 3 of 4")).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Close"));
    fireEvent.keyDown(viewer, { key: "ArrowRight" });
    expect(within(viewer).getByText("Picture 4 of 4")).toBeTruthy();
    expect(within(viewer).queryByRole("button", { name: "Next picture" })).toBeNull();          // no wrap-around
    fireEvent.keyDown(viewer, { key: "Home" });
    expect(within(viewer).getByText("Picture 1 of 4")).toBeTruthy();
    expect(within(viewer).queryByRole("button", { name: "Previous picture" })).toBeNull();
    fireEvent.click(within(viewer).getByRole("button", { name: "Picture 2" }));   // the thumbnail strip
    expect(within(viewer).getByText("Picture 2 of 4")).toBeTruthy();
    fireEvent.keyDown(viewer, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(third));
  });

  it("opens the 4th of 7 from the +3 tile, and offers the original and a download", async () => {
    render(<MediaGallery media={[1, 2, 3, 4, 5, 6, 7].map(pic)} />);
    fireEvent.click(screen.getByRole("button", { name: /^Open picture 4 of 7/ }));
    const viewer = await screen.findByRole("dialog", { name: "Picture viewer" });
    expect(within(viewer).getByText("4 / 7")).toBeTruthy();
    expect(within(viewer).getByRole("link", { name: "Open original" }).getAttribute("href")).toBe("/files/p4.jpg");
    expect(within(viewer).getByRole("link", { name: "Download" }).getAttribute("download")).toBe("photo 4.jpg");
  });

  it("says when a picture couldn't load, with Retry", async () => {
    render(<MediaGallery media={[pic(1)]} />);
    fireEvent.click(screen.getByRole("button", { name: "Open picture 1 of 1: Picture" }));
    const viewer = await screen.findByRole("dialog");
    fireEvent.error(within(viewer).getByRole("img", { name: "Picture" }));
    expect(within(viewer).getByRole("alert").textContent).toContain("This picture couldn't load.");
    fireEvent.click(within(viewer).getByRole("button", { name: "Try again" }));
    expect(within(viewer).getByRole("img", { name: "Picture" })).toBeTruthy();
  });

  it("closes on Back instead of leaving the page, and takes its history entry away when closed (E62-S02)", async () => {
    // earlier tests unmount with the viewer open, which pops its entry asynchronously: let that settle first
    await new Promise((resolve) => setTimeout(resolve, 50));
    window.history.replaceState(null, "");
    render(<MediaGallery media={[1, 2].map(pic)} />);
    const first = screen.getByRole("button", { name: "Open picture 1 of 2: Picture" });
    first.focus();
    fireEvent.click(first);
    await screen.findByRole("dialog", { name: "Picture viewer" });
    expect(window.history.state?.mediaViewer).toBe(true);
    window.history.back();                                                   // the Back button or gesture
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect(window.history.state?.mediaViewer).toBeFalsy();
    // closing it another way (Esc) pops the entry too, so Back afterwards leaves the page as usual
    fireEvent.click(first);
    const viewer = await screen.findByRole("dialog");
    fireEvent.keyDown(viewer, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(window.history.state?.mediaViewer).toBeFalsy());
  });

  it("writes a video's length as a clock", () => {
    expect(clock(42)).toBe("0:42");
    expect(clock(725)).toBe("12:05");
  });

  it("names a picture by who sent it, never by its file's name (MD-1, #1678)", async () => {
    render(<MediaGallery media={[{ id: "m1", kind: "IMAGE", url: "/media/m1", name: "IMG_20261214_2041.jpg" }]} from="Ana Lopes" />);
    expect(screen.getByRole("button", { name: "Open picture 1 of 1: Picture from Ana Lopes" })).toBeTruthy();
    expect(screen.queryByText(/IMG_2026/)).toBeNull();
  });
});
