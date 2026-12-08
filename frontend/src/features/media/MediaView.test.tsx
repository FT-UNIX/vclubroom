import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MediaView } from "./MediaView";

afterEach(cleanup);

describe("MediaView", () => {
  it("renders an image, a video player or an audio player by kind", () => {
    const { container, rerender } = render(<MediaView media={{ kind: "IMAGE", url: "/media-private/a.png" }} alt="A cat" />);
    expect(container.querySelector("img")?.getAttribute("alt")).toBe("A cat");

    rerender(<MediaView media={{ kind: "VIDEO", url: "/media-private/b.mp4" }} />);
    expect(container.querySelector("video")?.hasAttribute("controls")).toBe(true);

    rerender(<MediaView media={{ kind: "AUDIO", url: "/media-private/c.mp3" }} />);
    expect(container.querySelector("audio")?.getAttribute("src")).toBe("/media-private/c.mp3");
  });

  it("reserves a picture's or video's shape from its size, and keeps today's behaviour without one (E62-S11)", () => {
    const { container, rerender } = render(<MediaView media={{ kind: "IMAGE", url: "/media-private/a.png", width: 1600, height: 900 }} />);
    const img = container.querySelector("img")!;
    expect([img.getAttribute("width"), img.getAttribute("height"), img.style.aspectRatio]).toEqual(["1600", "900", "1600 / 900"]);

    rerender(<MediaView media={{ kind: "VIDEO", url: "/media-private/b.mp4", width: 720, height: 1280 }} />);
    expect(container.querySelector("video")!.style.aspectRatio).toBe("720 / 1280");

    rerender(<MediaView media={{ kind: "IMAGE", url: "/media-private/c.png", width: null, height: null }} />);
    expect(container.querySelector("img")!.hasAttribute("width")).toBe(false);
    expect(container.querySelector("img")!.style.aspectRatio).toBe("");
  });
});
