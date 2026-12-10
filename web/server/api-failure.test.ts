import { describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/errors";
import { apiFailure } from "./api-failure";

describe("apiFailure (#828): one line, never a stack", () => {
  it("names a timeout, a status, or what failed", () => {
    expect(apiFailure("GET /api/me", new DOMException("signal timed out", "TimeoutError"))).toBe("API timeout: GET /api/me");
    expect(apiFailure("GET /api/me", new ApiError(502, null))).toBe("API error: GET /api/me answered 502");
    expect(apiFailure("public data", new Error("GET /api/public/landing answered 503"))).toBe("API error: public data failed (GET /api/public/landing answered 503)");
    expect(apiFailure("x", "?")).toBe("API error: x failed (unknown)");
    expect(apiFailure("x", new Error("a\nb")).split("\n")).toHaveLength(1);
  });
});
