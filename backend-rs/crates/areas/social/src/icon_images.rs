//! A fetched icon (PNG, JPEG, GIF, BMP or ICO, the last with PNG or bitmap entries) as 32 and 64 px PNGs, as Java's
//! `IconImages`. The bytes come from any site, so decoding runs under the image crate's limits: no side over 1024 px
//! and a few MiB of memory at most, checked by the decoders themselves while they read, so a header that lies (a GIF
//! frame bigger than its screen, an ICO entry bigger than its directory says) can't make a huge allocation.

use std::io::Cursor;

use image::imageops::{self, FilterType};
use image::{DynamicImage, ImageFormat, ImageReader, Limits, RgbaImage};

/// The largest side decoded (Java's `MAX_SIDE`).
pub const MAX_SIDE: u32 = 1024;
/// The most a decoder may allocate: one 1024 × 1024 RGBA frame and change.
pub const MAX_ALLOC: u64 = 6 * 1024 * 1024;

/// The 32 and 64 px PNGs, or None for anything that isn't a usable picture.
#[must_use]
pub fn normalise(bytes: &[u8]) -> Option<(Vec<u8>, Vec<u8>)> {
    let image = decode(bytes)?;
    if image.width() < 8 || image.height() < 8 {
        return None;
    }
    let rgba = image.to_rgba8();
    Some((png(&scale(&rgba, 32))?, png(&scale(&rgba, 64))?))
}

fn limits() -> Limits {
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    limits.max_alloc = Some(MAX_ALLOC);
    limits
}

fn decode(bytes: &[u8]) -> Option<DynamicImage> {
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format().ok()?;
    if !matches!(
        reader.format(),
        Some(ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::Gif | ImageFormat::Bmp | ImageFormat::Ico)
    ) {
        return None;
    }
    reader.limits(limits());
    reader.decode().ok()
}

/// Fitted in a `side` square, centred on transparency: halved while it's at least twice the size (a cleaner result,
/// as Java's), then to the size.
fn scale(source: &RgbaImage, side: u32) -> RgbaImage {
    let mut current = source.clone();
    while current.width().max(current.height()) >= side * 2 {
        let (w, h) = ((current.width() / 2).max(1), (current.height() / 2).max(1));
        current = imageops::resize(&current, w, h, FilterType::Triangle);
    }
    let longest = f64::from(current.width().max(current.height()));
    let fit = |n: u32| {
        // At most `side`: the cast can't truncate anything that matters.
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let scaled = (f64::from(n) * f64::from(side) / longest).round() as u32;
        scaled.clamp(1, side)
    };
    let (w, h) = (fit(current.width()), fit(current.height()));
    let fitted = imageops::resize(&current, w, h, FilterType::CatmullRom);
    let mut canvas = RgbaImage::new(side, side);
    imageops::overlay(&mut canvas, &fitted, i64::from((side - w) / 2), i64::from((side - h) / 2));
    canvas
}

fn png(image: &RgbaImage) -> Option<Vec<u8>> {
    let mut out = Cursor::new(Vec::new());
    image.write_to(&mut out, ImageFormat::Png).ok()?;
    Some(out.into_inner())
}

#[cfg(test)]
mod tests {
    use image::{Rgba, RgbaImage};

    use super::*;

    fn encoded(w: u32, h: u32, format: ImageFormat) -> Vec<u8> {
        let image = RgbaImage::from_pixel(w, h, Rgba([200, 30, 30, 255]));
        let mut out = Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(image).write_to(&mut out, format).unwrap();
        out.into_inner()
    }

    fn side(png: &[u8]) -> (u32, u32) {
        let image = image::load_from_memory_with_format(png, ImageFormat::Png).unwrap();
        (image.width(), image.height())
    }

    #[test]
    fn icons_come_out_as_32_and_64_px_pngs() {
        for format in [ImageFormat::Png, ImageFormat::Gif, ImageFormat::Bmp, ImageFormat::Ico] {
            let (small, large) = normalise(&encoded(48, 48, format)).unwrap_or_else(|| panic!("{format:?}"));
            assert_eq!((side(&small), side(&large)), ((32, 32), (64, 64)), "{format:?}");
        }
    }

    #[test]
    fn a_wide_icon_is_centred_on_transparency() {
        let (small, _) = normalise(&encoded(400, 100, ImageFormat::Png)).unwrap();
        let image = image::load_from_memory(&small).unwrap().to_rgba8();
        assert_eq!(image.get_pixel(16, 0)[3], 0, "transparent above");
        assert_eq!(image.get_pixel(16, 16)[3], 255, "the picture in the middle");
    }

    #[test]
    fn tiny_huge_and_foreign_pictures_are_refused() {
        assert_eq!(normalise(&encoded(4, 4, ImageFormat::Png)), None, "under 8 px");
        assert_eq!(normalise(&encoded(1100, 20, ImageFormat::Png)), None, "over 1024 px");
        assert_eq!(normalise(b"<svg xmlns='http://www.w3.org/2000/svg'/>"), None);
        assert_eq!(normalise(b""), None);
    }

    /// A PNG whose header claims 60000 × 60000 with almost no data: refused from its header, nothing allocated.
    #[test]
    fn a_png_that_claims_to_be_huge_is_refused() {
        let mut png = encoded(16, 16, ImageFormat::Png);
        // IHDR's width and height (after the 8-byte signature, the chunk's length and type), then its CRC.
        png[16..20].copy_from_slice(&60_000u32.to_be_bytes());
        png[20..24].copy_from_slice(&60_000u32.to_be_bytes());
        let crc = crc32(&png[12..29]);
        png[29..33].copy_from_slice(&crc.to_be_bytes());
        assert_eq!(normalise(&png), None);
    }

    /// A GIF whose screen is 16 × 16 but whose one frame says 60000 × 60000: the frame's buffer would be 14 GB, and
    /// the decoder's allocation limit refuses it.
    #[test]
    fn a_gif_frame_bigger_than_its_screen_is_refused() {
        let mut gif = Vec::new();
        gif.extend_from_slice(b"GIF89a");
        gif.extend_from_slice(&16u16.to_le_bytes());
        gif.extend_from_slice(&16u16.to_le_bytes());
        gif.extend_from_slice(&[0x80, 0, 0]); // a global colour table of 2
        gif.extend_from_slice(&[0, 0, 0, 255, 255, 255]);
        gif.push(0x2C); // image descriptor
        gif.extend_from_slice(&0u16.to_le_bytes());
        gif.extend_from_slice(&0u16.to_le_bytes());
        gif.extend_from_slice(&60_000u16.to_le_bytes());
        gif.extend_from_slice(&60_000u16.to_le_bytes());
        gif.push(0);
        gif.extend_from_slice(&[2, 2, 0x4C, 0x01, 0]); // a tiny LZW stream
        gif.push(0x3B);
        assert_eq!(normalise(&gif), None);
    }

    /// An ICO whose directory says 16 × 16 for a PNG entry that is 2000 × 2000.
    #[test]
    fn an_ico_entry_bigger_than_its_directory_says_is_refused() {
        let entry = encoded(2000, 2000, ImageFormat::Png);
        let mut ico = vec![0, 0, 1, 0, 1, 0];
        ico.extend_from_slice(&[16, 16, 0, 0, 1, 0, 32, 0]);
        ico.extend_from_slice(&u32::try_from(entry.len()).unwrap().to_le_bytes());
        ico.extend_from_slice(&22u32.to_le_bytes());
        ico.extend_from_slice(&entry);
        assert_eq!(normalise(&ico), None);
    }

    fn crc32(bytes: &[u8]) -> u32 {
        let mut crc = 0xFFFF_FFFFu32;
        for &b in bytes {
            crc ^= u32::from(b);
            for _ in 0..8 {
                crc = if crc & 1 == 1 { (crc >> 1) ^ 0xEDB8_8320 } else { crc >> 1 };
            }
        }
        !crc
    }
}
