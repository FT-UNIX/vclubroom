import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { isAborted, uploadMedia, UploadTooLarge } from "./uploadMedia";

vi.mock("@/shared/api/client", () => ({ api: { POST: vi.fn() } }));

/** A stand-in for the browser's XMLHttpRequest that records what it was asked to do. */
class FakeXhr {
  static last: FakeXhr;
  static status = 200;
  method = "";
  url = "";
  headers: Record<string, string> = {};
  body: unknown;
  status = 0;
  upload: { onprogress?: (e: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
  onload?: () => void;
  onerror?: () => void;
  constructor() { FakeXhr.last = this; }
  open(method: string, url: string) { this.method = method; this.url = url; }
  setRequestHeader(name: string, value: string) { this.headers[name] = value; }
  send(body: unknown) {
    this.body = body;
    this.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 });
    this.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 });
    this.status = FakeXhr.status;
    this.onload?.();
  }
}

const slot = { mediaId: "m1", uploadUrl: "http://localhost:5173/media-private/post_attachment/2026/10/m1?X-Amz-Signature=x",
  method: "PUT", headers: { host: ["localhost:5173"], "content-type": ["image/png"] } };

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  FakeXhr.status = 200;
});

describe("uploadMedia", () => {
  it("asks for a slot, PUTs the file with the signed headers, reports progress, then completes", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    vi.mocked(api.POST).mockResolvedValueOnce({ data: slot } as never).mockResolvedValueOnce({ data: {} } as never);
    const file = new File(["png bytes"], "cat.png", { type: "image/png" });
    const progress: number[] = [];

    await expect(uploadMedia(file, "POST_ATTACHMENT", (p) => progress.push(p))).resolves.toBe("m1");

    expect(vi.mocked(api.POST).mock.calls[0]).toEqual(["/api/media/uploads",
      { body: { purpose: "POST_ATTACHMENT", fileName: "cat.png", contentType: "image/png", sizeBytes: 9 } }]);
    expect(FakeXhr.last.method).toBe("PUT");
    expect(FakeXhr.last.url).toBe(slot.uploadUrl);
    expect(FakeXhr.last.headers).toEqual({ "content-type": "image/png" });        // not Host: the browser sets it
    expect(FakeXhr.last.body).toBe(file);
    expect(progress).toEqual([50, 100]);
    expect(vi.mocked(api.POST).mock.calls[1]).toEqual(["/api/media/{mediaId}/complete", { params: { path: { mediaId: "m1" } } }]);
  });

  it("sends a photo without its GPS and camera data, but a profile picture as its dialog made it (#1468)", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const exif = [0xff, 0xe1, 0x00, 0x10, ...Array.from("Exif\0\0GPS 38N", (c) => c.charCodeAt(0))];
    const photo = new File([new Uint8Array([0xff, 0xd8, ...exif, 0xff, 0xda, 0x00, 0x02, 0x55, 0xff, 0xd9])], "beach.jpg", { type: "image/jpeg" });
    vi.mocked(api.POST).mockResolvedValue({ data: slot } as never);
    // the browser draws it (jsdom can't): the canvas writes the picture back with the encoder's own EXIF, which is dropped
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 2, height: 2, close: vi.fn() }));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (done) { done(new Blob([photo], { type: "image/jpeg" })); });
    const preparing = vi.fn();
    await uploadMedia(photo, "POST_ATTACHMENT", undefined, undefined, preparing);
    expect(preparing.mock.calls).toEqual([[true], [false]]);                            // "Preparing…", then the upload
    const sent = FakeXhr.last.body as File;
    const bytes = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String.fromCharCode(...new Uint8Array(reader.result as ArrayBuffer)));
      reader.readAsArrayBuffer(sent);
    });
    expect(bytes).not.toContain("GPS");
    expect(vi.mocked(api.POST).mock.calls[0]![1]).toMatchObject({ body: { sizeBytes: sent.size, contentType: "image/jpeg" } });

    await uploadMedia(photo, "PROFILE_PICTURE");
    expect(FakeXhr.last.body).toBe(photo);
  });

  it("stops when storage refuses the upload", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    FakeXhr.status = 403;
    vi.mocked(api.POST).mockResolvedValueOnce({ data: slot } as never);

    await expect(uploadMedia(new File(["x"], "cat.png", { type: "image/png" }), "POST_ATTACHMENT")).rejects.toThrow("Upload failed (403)");
    expect(api.POST).toHaveBeenCalledTimes(1);                                   // no completion
  });

  it("says plainly when the proxy refuses a file as too big (#1152)", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    FakeXhr.status = 413;
    vi.mocked(api.POST).mockResolvedValueOnce({ data: slot } as never);

    const upload = uploadMedia(new File(["x"], "photo.jpg", { type: "image/jpeg" }), "CLUB_BANNER");
    await expect(upload).rejects.toBeInstanceOf(UploadTooLarge);
    await expect(upload).rejects.toThrow("This file is too big to upload.");
  });

  it("stops the PUT when cancelled, and never completes the upload (UP-2)", async () => {
    class HangingXhr extends FakeXhr {
      onabort?: () => void;
      aborted = false;
      override send(body: unknown) { this.body = body; }                    // the bytes are still on their way
      abort() { this.aborted = true; this.onabort?.(); }
    }
    vi.stubGlobal("XMLHttpRequest", HangingXhr);
    vi.mocked(api.POST).mockResolvedValueOnce({ data: slot } as never);
    const controller = new AbortController();
    const upload = uploadMedia(new File(["x"], "clip.mp4", { type: "video/mp4" }), "POST_ATTACHMENT", undefined, controller.signal);
    await vi.waitFor(() => expect(FakeXhr.last).toBeInstanceOf(HangingXhr));
    controller.abort();
    await expect(upload).rejects.toSatisfy(isAborted);
    expect((FakeXhr.last as HangingXhr).aborted).toBe(true);
    expect(api.POST).toHaveBeenCalledTimes(1);                              // no /complete
  });
});
