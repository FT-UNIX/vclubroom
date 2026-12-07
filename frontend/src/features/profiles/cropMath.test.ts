import { describe, expect, it } from "vitest";
import { clampCrop, initialCrop, sourceRect, zoomTo } from "./cropMath";

describe("crop geometry (E42-S01)", () => {
  it("starts centred, covering the frame, and saves the middle square", () => {
    const crop = initialCrop(800, 400, 200);                       // wide: height fills the frame
    expect(crop).toEqual({ zoom: 1, x: -100, y: 0 });
    expect(sourceRect(crop, 800, 400, 200)).toEqual({ sx: 200, sy: 0, size: 400 });
  });

  it("never leaves a gap, and zooms around the centre", () => {
    expect(clampCrop({ zoom: 1, x: 50, y: -30 }, 800, 400, 200)).toEqual({ zoom: 1, x: 0, y: 0 });
    expect(clampCrop({ zoom: 1, x: -999, y: 0 }, 800, 400, 200)).toEqual({ zoom: 1, x: -200, y: 0 });
    const zoomed = zoomTo(initialCrop(400, 400, 200), 2, 400, 400, 200);
    expect(zoomed).toEqual({ zoom: 2, x: -100, y: -100 });
    expect(sourceRect(zoomed, 400, 400, 200)).toEqual({ sx: 100, sy: 100, size: 200 });
    expect(clampCrop({ zoom: 9, x: 0, y: 0 }, 400, 400, 200).zoom).toBe(4);
  });
});
