import { describe, expect, it } from "vitest";
import { visitorHeaders } from "./visitor";

describe("the visitor's address for the API (#1467)", () => {
  it("is the first X-Forwarded-For address, as CF-Connecting-IP", () => {
    expect(visitorHeaders(new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.2" }))).toEqual({ "cf-connecting-ip": "203.0.113.7" });
    expect(visitorHeaders(new Headers())).toEqual({});
  });
});
