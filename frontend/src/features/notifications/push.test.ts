import { describe, expect, it } from "vitest";
import { deviceName } from "./push";

const CHROME_ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
const SAFARI_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const FIREFOX_LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0";
const EDGE_WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0";

describe("deviceName (PU-4)", () => {
  it.each([
    [CHROME_ANDROID, "Chrome on Android"], [SAFARI_IPHONE, "Safari on iPhone"], [FIREFOX_LINUX, "Firefox on Linux"],
    [EDGE_WINDOWS, "Edge on Windows"], ["", "A browser"],
  ])("names %j", (userAgent, name) => expect(deviceName({ platform: "web", userAgent })).toBe(name));

  it("names the phone apps by platform", () => {
    expect(deviceName({ platform: "apns", userAgent: null })).toBe("iPhone app");
    expect(deviceName({ platform: "fcm", userAgent: null })).toBe("Android app");
  });
});
