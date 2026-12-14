import { afterEach, describe, expect, it, vi } from "vitest";
import { dropMetadata, withoutMetadata } from "./withoutMetadata";

const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
const segment = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body];

/** A JPEG as a phone writes it: JFIF, EXIF with a GPS position and the camera, IPTC, then the image data. */
const photo = new Uint8Array([
  0xff, 0xd8,
  ...segment(0xe0, ascii("JFIF\0\x01\x01")),
  ...segment(0xe1, ascii("Exif\0\0GPS 38.7369N 9.1427W Pixel 9")),
  ...segment(0xed, ascii("Photoshop 3.0\0IPTC Lisbon")),
  ...segment(0xfe, ascii("comment")),
  0xff, 0xda, 0x00, 0x04, 0x01, 0x02, 0x11, 0x22, 0x33, 0xff, 0xd9,
]);
const text = (bytes: Uint8Array) => String.fromCharCode(...bytes);

async function read(file: File): Promise<Uint8Array> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.readAsArrayBuffer(file);
  });
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("photos lose where and with what they were taken (#1468)", () => {
  it("a JPEG's GPS, camera and IPTC segments are dropped, its picture data whole", async () => {
    const bytes = dropMetadata(photo, "image/jpeg");
    expect(text(bytes)).not.toMatch(/Exif|GPS|IPTC|Pixel|comment/);
    expect(text(bytes)).toContain("JFIF");                                  // how to show it stays
    expect(Array.from(bytes.slice(-11))).toEqual([0xff, 0xda, 0x00, 0x04, 0x01, 0x02, 0x11, 0x22, 0x33, 0xff, 0xd9]);
  });

  it("sends a picture the browser can't draw unchanged, so its orientation stays (F1468-2: the server strips)", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("can't decode")));
    const file = new File([photo], "IMG_1234.jpg", { type: "image/jpeg" });
    expect(await withoutMetadata(file)).toBe(file);
  });

  it("leaves WebP to the server, never drawing it, so an animated one keeps moving (F1468-1)", async () => {
    const decode = vi.fn();
    vi.stubGlobal("createImageBitmap", decode);
    const webp = new File(["RIFF....WEBPVP8X....ANIM"], "dance.webp", { type: "image/webp" });
    expect(await withoutMetadata(webp)).toBe(webp);
    expect(decode).not.toHaveBeenCalled();
  });

  it("sends the original when the redraw comes out bigger (F1468-3: it could pass the size limit)", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 4, height: 3, close: vi.fn() }));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as never);
    const big = new Uint8Array(photo.length * 4).fill(0x20);
    big.set([0xff, 0xd8], 0);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (done) { done(new Blob([big], { type: "image/jpeg" })); });
    const file = new File([photo], "IMG_1234.jpg", { type: "image/jpeg" });
    expect(await withoutMetadata(file)).toBe(file);
  });

  it("stops at once when the upload is cancelled while the photo is being drawn", async () => {
    let finish: (value: unknown) => void = () => {};
    vi.stubGlobal("createImageBitmap", vi.fn(() => new Promise((resolve) => { finish = resolve; })));
    const controller = new AbortController();
    const pending = withoutMetadata(new File([photo], "IMG_1234.jpg", { type: "image/jpeg" }), controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    finish({ width: 1, height: 1, close: vi.fn() });
  });

  it("draws it upright first, and drops what an encoder still wrote", async () => {
    const close = vi.fn();
    const decode = vi.fn().mockResolvedValue({ width: 4, height: 3, close });
    vi.stubGlobal("createImageBitmap", decode);
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (done) { done(new Blob([photo], { type: "image/jpeg" })); });
    const file = new File([photo], "IMG_1234.jpg", { type: "image/jpeg" });

    const out = await withoutMetadata(file);
    expect(decode).toHaveBeenCalledWith(file, { imageOrientation: "from-image" });   // the EXIF orientation, applied
    expect(drawImage).toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
    expect(text(await read(out))).not.toMatch(/GPS/);
  });

  it("drops a PNG's EXIF and text chunks", () => {
    const chunk = (name: string, body: number[]) => [0, 0, 0, body.length, ...ascii(name), ...body, 0, 0, 0, 0];
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ...chunk("IHDR", [1, 2, 3]), ...chunk("eXIf", ascii("GPS")), ...chunk("tEXt", ascii("Camera")), ...chunk("IDAT", [9]),
      ...chunk("IEND", [])]);
    const out = text(dropMetadata(png, "image/png"));
    expect(out).not.toMatch(/eXIf|GPS|tEXt|Camera/);
    expect(out).toMatch(/IHDR[\s\S]*IDAT[\s\S]*IEND/);
  });

  it("leaves GIFs and videos as they are", async () => {
    const gif = new File(["GIF89a"], "party.gif", { type: "image/gif" });
    const clip = new File(["mp4"], "clip.mp4", { type: "video/mp4" });
    expect(await withoutMetadata(gif)).toBe(gif);
    expect(await withoutMetadata(clip)).toBe(clip);
  });
});
