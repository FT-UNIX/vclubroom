import { describe, expect, it } from "vitest";
import { clampView, IDENTITY, MAX_ZOOM, pinchView, settleView, startPinch, swipeAxis, swipeCloses, swipeSteps, zoomAt } from "./viewerGestures";

const stage = { w: 400, h: 800 };
const picture = { w: 400, h: 300 };                                          // fitted to the width

describe("the phone viewer's gestures (E62-S02)", () => {
  it("double-tap zooms with the tapped point staying under the finger", () => {
    const tapped = { x: 100, y: -50 };
    const v = zoomAt(IDENTITY, 2.5, tapped);
    // the picture's point that was under the finger (100, -50 from the centre) is still there: t + s × L
    expect(v.x + v.s * 100).toBeCloseTo(100);
    expect(v.y + v.s * -50).toBeCloseTo(-50);
  });

  it("keeps a zoomed picture inside its edges, and centred along a side that fits", () => {
    const v = clampView({ s: 2, x: 900, y: 900 }, picture, stage);
    expect(v.x).toBe(200);                                                   // (400 × 2 − 400) / 2
    expect(v.y).toBe(0);                                                     // 600 high in 800: no room to move
  });

  it("pinches around the fingers' midpoint, which can travel while pinching", () => {
    const p = startPinch(IDENTITY, { x: 50, y: 0 }, 100);
    const v = pinchView(p, { x: 80, y: 20 }, 200);                           // twice as far apart, moved by (30, 20)
    expect(v.s).toBe(2);
    expect(v.x + v.s * 50).toBeCloseTo(80);                                  // the pinched point followed the midpoint
    expect(v.y + v.s * 0).toBeCloseTo(20);
    expect(pinchView(p, { x: 0, y: 0 }, 10_000).s).toBe(MAX_ZOOM);
  });

  it("springs back to fit after a pinch that barely zoomed", () => {
    expect(settleView({ s: 1.03, x: 5, y: 5 }, picture, stage)).toBe(IDENTITY);
    expect(settleView({ s: 0.8, x: 0, y: 0 }, picture, stage)).toBe(IDENTITY);
    expect(settleView({ s: 3, x: 0, y: 0 }, picture, stage).s).toBe(3);
  });

  it("tells a sideways swipe from a swipe down, and ignores up and small moves", () => {
    expect(swipeAxis(-40, 5)).toBe("x");
    expect(swipeAxis(5, 40)).toBe("y");
    expect(swipeAxis(0, -60)).toBeNull();
    expect(swipeAxis(6, 6)).toBeNull();
  });

  it("steps after a fifth of the width or a flick, and closes past 120 px down or a flick", () => {
    expect(swipeSteps(-90, 600, 400)).toBe(true);
    expect(swipeSteps(-60, 600, 400)).toBe(false);
    expect(swipeSteps(-60, 80, 400)).toBe(true);
    expect(swipeCloses(130, 900)).toBe(true);
    expect(swipeCloses(60, 900)).toBe(false);
    expect(swipeCloses(60, 60)).toBe(true);
  });
});
