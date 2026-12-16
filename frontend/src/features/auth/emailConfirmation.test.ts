import { describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/errors";
import { resendFailedLine } from "./emailConfirmation";

describe("resending the email link (#1771)", () => {
  it("names the mail only when the mail didn't go out; a limit or our side say so in their own words", () => {
    const mail = new ApiError(503, { status: 503, code: "MAIL_NOT_SENT" });
    expect(resendFailedLine(mail, true)).toBe("We couldn't send the link. Check the mail settings, then send it again.");
    expect(resendFailedLine(mail, false)).toBe("We couldn't send the link right now. Try again in a few minutes.");
    expect(resendFailedLine(new ApiError(429, { status: 429, code: "RATE_LIMITED", retryAfter: 30 }), true)).not.toContain("mail settings");
    expect(resendFailedLine(new ApiError(500, { status: 500 }), true)).toBe("Something went wrong on our side. Try again.");
  });
});
