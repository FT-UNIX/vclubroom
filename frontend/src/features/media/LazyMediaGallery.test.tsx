import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// the gallery's file is gone (a deploy) or the network dropped, the first time; then it loads
const { network } = vi.hoisted(() => ({ network: { down: true } }));
vi.mock("./MediaGallery", () => ({
  get MediaGallery() {
    if (network.down) throw new TypeError("Failed to fetch dynamically imported module: /assets/MediaGallery.js");
    return () => <p>the gallery</p>;
  },
}));
vi.mock("@/shared/lib/appUpdate", async (actual) => ({ ...(await actual<object>()), whyLoadFailed: vi.fn(async () => "other") }));

import { MediaGallery } from "./LazyMediaGallery";

afterEach(cleanup);
const pic = (id: string) => ({ id, url: `/m/${id}.png`, kind: "IMAGE", width: 800, height: 600 }) as never;

describe("Community's gallery on demand (P-CH-1)", () => {
  it("says what's loading, keeps its boxes on a failure with Try again, and loads afresh", async () => {
    render(<MediaGallery media={[pic("a"), pic("b")]} />);
    expect(screen.getByText("2 pictures, loading")).toBeTruthy();
    expect(await screen.findByText("Couldn't load the pictures.")).toBeTruthy();
    network.down = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("the gallery")).toBeTruthy();
  });
});
