import { describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/errors";
import { fieldFailures } from "./fieldFailures";

const invalid = (errors: { field: string; message: string }[]) => new ApiError(400, { status: 400, code: "VALIDATION_FAILED", errors } as never);
const words = { name: { required: "Give the group a name.", tooLong: "Use 40 characters or fewer." }, description: { tooLong: "Use 500 characters or fewer." } };

describe("server field errors in the form's own words (#1704)", () => {
  it("says empty or too long per field, never the server's text", () => {
    expect(fieldFailures(invalid([{ field: "name", message: "must not be blank" }]), words)).toEqual({ name: "Give the group a name." });
    expect(fieldFailures(invalid([{ field: "name", message: "size must be between 1 and 40" }, { field: "description", message: "size must be between 0 and 500" }]), words))
      .toEqual({ name: "Use 40 characters or fewer.", description: "Use 500 characters or fewer." });
  });

  it("says a malformed value in the field's invalid words", () => {
    expect(fieldFailures(invalid([{ field: "email", message: "must be a well-formed email address" }]), { email: { invalid: "Enter an email address, like ana@example.com." } }))
      .toEqual({ email: "Enter an email address, like ana@example.com." });
  });

  it("leaves fields the form doesn't have, and other failures, to the toast", () => {
    expect(fieldFailures(invalid([{ field: "userAgent", message: "size must be between 0 and 1000" }]), words)).toEqual({});
    expect(fieldFailures(new ApiError(500, { status: 500 } as never), words)).toEqual({});
  });

  it("puts a refusal that's about a field at that field", () => {
    const taken = new ApiError(409, { status: 409, code: "GROUP_NAME_TAKEN", detail: "x" } as never);
    expect(fieldFailures(taken, words, { GROUP_NAME_TAKEN: ["name", "A group already has that name. Choose another."] }))
      .toEqual({ name: "A group already has that name. Choose another." });
  });
});
