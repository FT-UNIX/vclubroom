import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { pictureData } = await import("./og");

const png = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Response(body, { headers: { "content-type": "image/png", ...headers } });

afterEach(() => vi.unstubAllGlobals());

describe("a club picture for a share preview (#1453)", () => {
  it("is a data URL when it's small enough", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => png(new Uint8Array([1, 2, 3]))));
    expect(await pictureData("/media/p.png")).toBe("data:image/png;base64,AQID");
  });

  it("isn't read at all when it says it's too big", async () => {
    const pull = vi.fn();
    const body = new ReadableStream({ pull });
    vi.stubGlobal("fetch", vi.fn(async () => png(body, { "content-length": "3000000" })));
    expect(await pictureData("/media/big.png")).toBeNull();
    expect(pull.mock.calls.length).toBeLessThanOrEqual(1);                 // at most the stream's own first pull
  });

  it("stops reading once it passes the limit, when it doesn't say its size", async () => {
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { sent += 1; controller.enqueue(new Uint8Array(500_000)); if (sent > 50) controller.close(); },
    });
    vi.stubGlobal("fetch", vi.fn(async () => png(body)));
    expect(await pictureData("/media/endless.png")).toBeNull();
    expect(sent).toBeLessThan(10);                                         // 2 MB is five chunks: it gave up there
  });
});
