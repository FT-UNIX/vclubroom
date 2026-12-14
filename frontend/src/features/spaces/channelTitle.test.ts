import { describe, expect, it } from "vitest";
import { channelTitle } from "./ChannelPage";

describe("channel tab titles (#1183)", () => {
  it("names the channel as each kind reads", () => {
    expect(channelTitle("random", "CHAT")).toBe("#random");
    expect(channelTitle("Ideas", "FORUM")).toBe("Ideas (forum)");
  });
});
