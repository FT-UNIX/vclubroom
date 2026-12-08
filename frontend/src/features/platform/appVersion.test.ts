import { describe, expect, it } from "vitest";
import { appVersion } from "./appVersion";

describe("appVersion (E63-S01)", () => {
  it("names the software with its version, with or without a v", () => {
    expect(appVersion("v1.4.0", "v")).toBe("Clubroom App v1.4.0");
    expect(appVersion("1.4.0", "v")).toBe("Clubroom App v1.4.0");
    expect(appVersion("v1.5.0")).toBe("Clubroom App 1.5.0");
  });

  it("is just Clubroom App before the first release", () => {
    expect(appVersion(null, "v")).toBe("Clubroom App");
    expect(appVersion("", "v")).toBe("Clubroom App");
  });
});
