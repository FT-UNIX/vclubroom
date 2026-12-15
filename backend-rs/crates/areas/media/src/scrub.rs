//! What a photo says besides its pixels (#1468): GPS position, camera, times, names, comments. Uploads lose it before
//! they're READY, without re-encoding: the container is rewritten without its metadata, so the picture itself is the
//! same bytes. Colour (ICC profiles, gamma) and the way up (the EXIF orientation, rewritten alone) stay.

use std::fmt;

/// The file isn't what its type says, or ends early.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unreadable(&'static str);

impl fmt::Display for Unreadable {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.0)
    }
}

/// The file without its metadata; a type this doesn't know is returned as it is (audio, video: not pictures).
///
/// # Errors
/// [`Unreadable`] when the file doesn't parse as `content_type`.
pub fn strip(content_type: &str, file: &[u8]) -> Result<Vec<u8>, Unreadable> {
    match content_type {
        "image/jpeg" => jpeg(file),
        "image/png" => png(file),
        "image/webp" => webp(file),
        "image/gif" => gif(file),
        _ => Ok(file.to_vec()),
    }
}

fn take(file: &[u8], at: usize, len: usize) -> Result<&[u8], Unreadable> {
    file.get(at..at.checked_add(len).ok_or(Unreadable("too long"))?).ok_or(Unreadable("the file ends early"))
}

fn be16(file: &[u8], at: usize) -> Result<usize, Unreadable> {
    take(file, at, 2).map(|b| usize::from(u16::from_be_bytes([b[0], b[1]])))
}

/// EXIF's way up (tag 0x0112) in a TIFF structure, when it's there and isn't "as stored" (1).
fn orientation(tiff: &[u8]) -> Option<u16> {
    let big = match tiff.get(..2)? {
        b"MM" => true,
        b"II" => false,
        _ => return None,
    };
    let u16_at = |at: usize| {
        let b = tiff.get(at..at + 2)?;
        Some(if big { u16::from_be_bytes([b[0], b[1]]) } else { u16::from_le_bytes([b[0], b[1]]) })
    };
    let u32_at = |at: usize| {
        let b: [u8; 4] = tiff.get(at..at + 4)?.try_into().ok()?;
        Some(if big { u32::from_be_bytes(b) } else { u32::from_le_bytes(b) })
    };
    let ifd = usize::try_from(u32_at(4)?).ok()?;
    let entries = usize::from(u16_at(ifd)?);
    (0..entries.min(512))
        .find_map(|i| {
            let entry = ifd + 2 + i * 12;
            // SHORT (3), one of them: the value sits in the entry's first two bytes
            (u16_at(entry)? == 0x0112 && u16_at(entry + 2)? == 3).then(|| u16_at(entry + 8)).flatten()
        })
        .filter(|o| (2..=8).contains(o))
}

/// A TIFF structure with the orientation only: nothing else a camera wrote.
fn orientation_only(way_up: u16) -> Vec<u8> {
    let mut t = b"MM\0\x2a\0\0\0\x08".to_vec(); // big-endian, the first directory right after the header
    t.extend_from_slice(&1u16.to_be_bytes()); // one entry
    t.extend_from_slice(&0x0112u16.to_be_bytes());
    t.extend_from_slice(&3u16.to_be_bytes()); // SHORT
    t.extend_from_slice(&1u32.to_be_bytes());
    t.extend_from_slice(&way_up.to_be_bytes());
    t.extend_from_slice(&[0, 0]);
    t.extend_from_slice(&0u32.to_be_bytes()); // no next directory
    t
}

/// JPEG: the segments that hold pictures and colour stay; EXIF, XMP, IPTC, comments and other application segments go,
/// and so does anything after the end of the picture (phones append more there).
fn jpeg(file: &[u8]) -> Result<Vec<u8>, Unreadable> {
    if !file.starts_with(&[0xFF, 0xD8]) {
        return Err(Unreadable("not a JPEG"));
    }
    let mut out = Vec::with_capacity(file.len());
    out.extend_from_slice(&[0xFF, 0xD8]);
    let mut at = 2;
    let mut turned = false;
    loop {
        if take(file, at, 1)?[0] != 0xFF {
            return Err(Unreadable("a JPEG segment doesn't start where it should"));
        }
        while take(file, at + 1, 1)?[0] == 0xFF {
            at += 1; // fill bytes
        }
        let marker = file[at + 1];
        match marker {
            0xD9 => {
                out.extend_from_slice(&[0xFF, 0xD9]);
                return Ok(out);
            }
            0x01 | 0xD0..=0xD7 => {
                out.extend_from_slice(&[0xFF, marker]);
                at += 2;
                continue;
            }
            _ => {}
        }
        let len = be16(file, at + 2)?;
        if len < 2 {
            return Err(Unreadable("a JPEG segment is too short"));
        }
        let segment = take(file, at, 2 + len)?;
        let body = &segment[4..];
        let keep = match marker {
            0xE0 => {
                // The code review: JFIF's fixed 14 bytes alone, its thumbnail (a second picture) gone; JFXX (only
                // ever a thumbnail) goes
                if body.starts_with(b"JFIF\0") && body.len() >= 14 {
                    let mut jfif = body[..14].to_vec();
                    jfif[12] = 0; // no thumbnail: 0 × 0
                    jfif[13] = 0;
                    out.extend_from_slice(&[0xFF, 0xE0]);
                    out.extend_from_slice(&16u16.to_be_bytes());
                    out.extend_from_slice(&jfif);
                }
                false
            }
            0xE2 => body.starts_with(b"ICC_PROFILE\0"),
            0xEE => body.starts_with(b"Adobe"),
            0xE1 => {
                if !turned && let Some(way_up) = body.strip_prefix(b"Exif\0\0").and_then(orientation) {
                    let mut exif = b"Exif\0\0".to_vec();
                    exif.extend_from_slice(&orientation_only(way_up));
                    out.extend_from_slice(&[0xFF, 0xE1]);
                    out.extend_from_slice(&u16::try_from(exif.len() + 2).unwrap_or(u16::MAX).to_be_bytes());
                    out.extend_from_slice(&exif);
                    turned = true;
                }
                false
            }
            0xE3..=0xED | 0xEF | 0xFE => false,
            _ => true,
        };
        if keep {
            out.extend_from_slice(segment);
        }
        at += 2 + len;
        if marker == 0xDA {
            // The compressed data runs to the next marker that isn't a stuffed 0xFF or a restart
            let start = at;
            loop {
                let byte = take(file, at, 1)?[0];
                if byte == 0xFF {
                    let next = take(file, at + 1, 1)?[0];
                    if next != 0x00 && !(0xD0..=0xD7).contains(&next) && next != 0xFF {
                        break;
                    }
                    at += if next == 0xFF { 1 } else { 2 };
                    continue;
                }
                at += 1;
            }
            out.extend_from_slice(&file[start..at]);
        }
    }
}

/// PNG: only the chunks that draw the picture (the code review's allow-list: a chunk nobody listed, such as caBX's
/// content credentials, may say where and who); everything after the end chunk goes.
fn png(file: &[u8]) -> Result<Vec<u8>, Unreadable> {
    const SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
    if !file.starts_with(SIGNATURE) {
        return Err(Unreadable("not a PNG"));
    }
    let mut out = SIGNATURE.to_vec();
    let mut at = SIGNATURE.len();
    loop {
        let len = take(file, at, 4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]))?;
        let len = usize::try_from(len).map_err(|_| Unreadable("a PNG chunk is too long"))?;
        let chunk = take(file, at, 12 + len)?; // length, type, data, CRC
        let kind = &chunk[4..8];
        if PNG_KEPT.contains(&kind) {
            out.extend_from_slice(chunk);
        }
        at += 12 + len;
        if kind == b"IEND" {
            return Ok(out);
        }
    }
}

/// The PNG chunks that draw the picture, its colour and its animation (APNG).
const PNG_KEPT: [&[u8]; 18] = [
    b"IHDR", b"PLTE", b"IDAT", b"IEND", b"tRNS", b"gAMA", b"cHRM", b"sRGB", b"iCCP", b"sBIT", b"bKGD", b"pHYs",
    b"cICP", b"mDCv", b"cLLi", b"acTL", b"fcTL", b"fdAT",
];

/// The WebP chunks that draw the picture, its alpha, its animation and its colour.
const WEBP_KEPT: [&[u8]; 7] = [b"VP8 ", b"VP8L", b"VP8X", b"ALPH", b"ANIM", b"ANMF", b"ICCP"];

/// WebP: only the chunks that draw the picture (the code review's allow-list: a C2PA chunk may carry GPS, device
/// and creator); EXIF's way up stays, alone, and the extended header stops announcing XMP and the rest.
fn webp(file: &[u8]) -> Result<Vec<u8>, Unreadable> {
    if take(file, 0, 4)? != b"RIFF" || take(file, 8, 4)? != b"WEBP" {
        return Err(Unreadable("not a WebP"));
    }
    let le32 = |at| take(file, at, 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
    let riff = usize::try_from(le32(4)?).map_err(|_| Unreadable("too long"))?;
    let end = riff.checked_add(8).filter(|e| *e <= file.len()).ok_or(Unreadable("the file ends early"))?;
    let mut chunks: Vec<(Vec<u8>, Vec<u8>)> = Vec::new();
    let mut way_up = None;
    let mut at = 12;
    while at < end {
        let kind = take(file, at, 4)?.to_vec();
        let len = usize::try_from(le32(at + 4)?).map_err(|_| Unreadable("too long"))?;
        let data = take(file, at + 8, len)?.to_vec();
        at += 8 + len + (len & 1);
        match kind.as_slice() {
            b"EXIF" => {
                // Some writers start it like JPEG's
                way_up = orientation(data.strip_prefix(b"Exif\0\0").unwrap_or(&data));
            }
            k if WEBP_KEPT.contains(&k) => chunks.push((kind, data)),
            _ => {}
        }
    }
    if at != end {
        return Err(Unreadable("a WebP chunk runs past the file"));
    }
    if let Some(way_up) = way_up {
        chunks.push((b"EXIF".to_vec(), orientation_only(way_up)));
    }
    let mut body = b"WEBP".to_vec();
    for (kind, mut data) in chunks {
        if kind == b"VP8X" {
            let Some(flags) = data.first_mut() else { return Err(Unreadable("a WebP header is empty")) };
            *flags &= !0x04; // no XMP
            if way_up.is_none() {
                *flags &= !0x08; // no EXIF
            }
        }
        body.extend_from_slice(&kind);
        body.extend_from_slice(&u32::try_from(data.len()).map_err(|_| Unreadable("too long"))?.to_le_bytes());
        body.extend_from_slice(&data);
        if data.len() & 1 == 1 {
            body.push(0);
        }
    }
    let mut out = b"RIFF".to_vec();
    out.extend_from_slice(&u32::try_from(body.len()).map_err(|_| Unreadable("too long"))?.to_le_bytes());
    out.extend_from_slice(&body);
    Ok(out)
}

/// GIF: comments and application extensions go, except the one that makes an animation loop.
fn gif(file: &[u8]) -> Result<Vec<u8>, Unreadable> {
    if !file.starts_with(b"GIF87a") && !file.starts_with(b"GIF89a") {
        return Err(Unreadable("not a GIF"));
    }
    let table = |packed: u8| if packed & 0x80 == 0 { 0 } else { 3 << ((packed & 7) + 1) };
    let mut at = 13 + table(take(file, 10, 1)?[0]);
    let mut out = take(file, 0, at)?.to_vec();
    // The sub-blocks from `at`, through their empty end: where they end
    let blocks = |mut at: usize| -> Result<usize, Unreadable> {
        loop {
            let len = usize::from(take(file, at, 1)?[0]);
            at += 1 + len;
            if len == 0 {
                return Ok(at);
            }
        }
    };
    loop {
        match take(file, at, 1)?[0] {
            0x3B => {
                out.push(0x3B);
                return Ok(out);
            }
            0x21 => {
                let label = take(file, at + 1, 1)?[0];
                let end = blocks(at + 2)?;
                let keep = match label {
                    0xFE => false,
                    0xFF => {
                        let first = take(file, at + 2, 1)?[0];
                        let id = take(file, at + 3, usize::from(first))?;
                        id == b"NETSCAPE2.0" || id == b"ANIMEXTS1.0"
                    }
                    _ => true,
                };
                if keep {
                    out.extend_from_slice(&file[at..end]);
                }
                at = end;
            }
            0x2C => {
                let packed = take(file, at + 9, 1)?[0];
                let data = at + 10 + table(packed) + 1; // the LZW code size, then the data's sub-blocks
                let end = blocks(data)?;
                out.extend_from_slice(&file[at..end]);
                at = end;
            }
            _ => return Err(Unreadable("a GIF block doesn't start where it should")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    type Bytes16 = fn(u16) -> [u8; 2];
    type Bytes32 = fn(u32) -> [u8; 4];

    /// A TIFF structure as a camera writes it: the way up, then where the photo was taken.
    fn camera_tiff(way_up: u16, little: bool) -> Vec<u8> {
        let (u16b, u32b): (Bytes16, Bytes32) =
            if little { (u16::to_le_bytes, u32::to_le_bytes) } else { (u16::to_be_bytes, u32::to_be_bytes) };
        let mut t = if little { b"II".to_vec() } else { b"MM".to_vec() };
        t.extend_from_slice(&u16b(42));
        t.extend_from_slice(&u32b(8));
        t.extend_from_slice(&u16b(2));
        for (tag, kind, value) in [(0x0112u16, 3u16, u32::from(way_up)), (0x8825, 4, 38)] {
            t.extend_from_slice(&u16b(tag));
            t.extend_from_slice(&u16b(kind));
            t.extend_from_slice(&u32b(1));
            if kind == 3 {
                t.extend_from_slice(&u16b(u16::try_from(value).unwrap()));
                t.extend_from_slice(&[0, 0]);
            } else {
                t.extend_from_slice(&u32b(value));
            }
        }
        t.extend_from_slice(&u32b(0));
        t.extend_from_slice(b"GPS 38.7369 N 9.1427 W Canon EOS");
        t
    }

    fn segment(marker: u8, body: &[u8]) -> Vec<u8> {
        let mut s = vec![0xFF, marker];
        s.extend_from_slice(&u16::try_from(body.len() + 2).unwrap().to_be_bytes());
        s.extend_from_slice(body);
        s
    }

    fn picture() -> image::RgbImage {
        image::RgbImage::from_fn(17, 9, |x, y| {
            image::Rgb([u8::try_from(x * 15).unwrap(), u8::try_from(y * 28).unwrap(), 90])
        })
    }

    fn encoded(format: image::ImageFormat) -> Vec<u8> {
        let mut out = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(picture()).write_to(&mut out, format).unwrap();
        out.into_inner()
    }

    fn says_where(file: &[u8]) -> bool {
        file.windows(4).any(|w| w == b"GPS ") || file.windows(6).any(|w| w == b"secret")
    }

    #[test]
    fn a_jpeg_keeps_its_picture_and_its_way_up_and_loses_the_rest() {
        let plain = encoded(image::ImageFormat::Jpeg);
        let mut exif = b"Exif\0\0".to_vec();
        exif.extend_from_slice(&camera_tiff(6, true));
        let mut tagged = plain[..2].to_vec();
        tagged.extend(segment(0xE1, &exif));
        tagged.extend(segment(0xE1, b"http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>secret</x:xmpmeta>"));
        tagged.extend(segment(0xED, b"Photoshop 3.0\0secret"));
        tagged.extend(segment(0xE2, b"ICC_PROFILE\0\x01\x01colour"));
        tagged.extend(segment(0xFE, b"secret comment"));
        tagged.extend_from_slice(&plain[2..]);
        tagged.extend_from_slice(b"secret trailer");

        let clean = strip("image/jpeg", &tagged).unwrap();
        assert!(!says_where(&clean), "nothing but the way up and the colour");
        let mut expected = plain[..2].to_vec();
        expected.extend(segment(0xE1, &[b"Exif\0\0".as_slice(), &orientation_only(6)].concat()));
        expected.extend(segment(0xE2, b"ICC_PROFILE\0\x01\x01colour"));
        expected.extend_from_slice(&plain[2..]);
        assert_eq!(clean, expected, "the picture's own segments, byte for byte");
        assert_eq!(orientation(&clean[12..]), Some(6)); // after SOI (2), the segment's marker and length (4), "Exif\0\0" (6)
        assert_eq!(
            image::load_from_memory(&clean).unwrap().to_rgb8(),
            image::load_from_memory(&plain).unwrap().to_rgb8()
        );
        assert_eq!(strip("image/jpeg", &clean).unwrap(), clean, "stripping twice changes nothing");
    }

    #[test]
    fn a_jpeg_the_right_way_up_gets_no_exif_at_all() {
        let plain = encoded(image::ImageFormat::Jpeg);
        let mut exif = b"Exif\0\0".to_vec();
        exif.extend_from_slice(&camera_tiff(1, false));
        let mut tagged = plain[..2].to_vec();
        tagged.extend(segment(0xE1, &exif));
        tagged.extend_from_slice(&plain[2..]);
        assert_eq!(strip("image/jpeg", &tagged).unwrap(), strip("image/jpeg", &plain).unwrap());
    }

    #[test]
    fn a_broken_file_is_unreadable() {
        let plain = encoded(image::ImageFormat::Jpeg);
        assert!(strip("image/jpeg", &plain[..plain.len() / 2]).is_err());
        assert!(strip("image/jpeg", b"\x89PNG\r\n\x1a\n").is_err(), "not what it says");
        let png = encoded(image::ImageFormat::Png);
        assert!(strip("image/png", &png[..png.len() - 5]).is_err());
        assert!(strip("image/gif", b"GIF89a\x01").is_err());
        assert!(strip("image/webp", b"RIFF\xff\0\0\0WEBP").is_err());
        assert_eq!(strip("video/mp4", b"anything").unwrap(), b"anything", "not a picture: as it is");
    }

    /// The code review: JFIF keeps its fixed 14 bytes with no thumbnail (a second, unstripped picture); JFXX goes.
    #[test]
    fn a_jpeg_loses_its_thumbnails() {
        let plain = encoded(image::ImageFormat::Jpeg);
        let mut jfif = b"JFIF\0\x01\x02\x00\x00\x01\x00\x01".to_vec();
        jfif.extend_from_slice(&[1, 1, 0xAB, 0xCD, 0xEF]); // a 1 × 1 thumbnail
        let mut tagged = plain[..2].to_vec();
        tagged.extend(segment(0xE0, &jfif));
        tagged.extend(segment(0xE0, b"JFXX\0\x10secret thumbnail"));
        tagged.extend_from_slice(&plain[2..]);
        let clean = strip("image/jpeg", &tagged).unwrap();
        assert!(!clean.windows(4).any(|w| w == b"JFXX") && !says_where(&clean), "no JFXX, no thumbnail");
        assert!(!clean.windows(3).any(|w| w == [0xAB, 0xCD, 0xEF]), "the thumbnail's pixels are gone");
        assert_eq!(&clean[2..20], &[&[0xFF, 0xE0, 0, 16][..], &jfif[..12], &[0, 0]].concat()[..], "JFIF, 0 × 0");
        assert_eq!(
            image::load_from_memory(&clean).unwrap().to_rgb8(),
            image::load_from_memory(&plain).unwrap().to_rgb8()
        );
    }

    #[test]
    fn a_png_loses_its_text_and_exif() {
        let plain = encoded(image::ImageFormat::Png);
        let chunk = |kind: &[u8], data: &[u8]| {
            let mut c = u32::try_from(data.len()).unwrap().to_be_bytes().to_vec();
            c.extend_from_slice(kind);
            c.extend_from_slice(data);
            c.extend_from_slice(&[0, 0, 0, 0]); // the CRC: never read here
            c
        };
        let ihdr_end = 8 + 12 + 13;
        let mut tagged = plain[..ihdr_end].to_vec();
        for (kind, data) in [
            (b"tEXt", b"Author\0secret".as_slice()),
            (b"eXIf", &camera_tiff(6, false)),
            (b"tIME", b"\x07\xea\x0c\x0d\x15\x00\x00"),
            (b"caBX", b"GPS secret content credentials"), // the code review: not on the list, so it goes
            (b"zzZz", b"secret"),                         // nor does anything nobody has named yet
        ] {
            tagged.extend(chunk(kind, data));
        }
        tagged.extend_from_slice(&plain[ihdr_end..]);
        tagged.extend_from_slice(b"secret");
        let clean = strip("image/png", &tagged).unwrap();
        assert_eq!(clean, plain);
    }

    #[test]
    fn a_webp_loses_exif_and_xmp_but_not_its_way_up() {
        let chunk = |kind: &[u8], data: &[u8]| {
            let mut c = kind.to_vec();
            c.extend_from_slice(&u32::try_from(data.len()).unwrap().to_le_bytes());
            c.extend_from_slice(data);
            if data.len() % 2 == 1 {
                c.push(0);
            }
            c
        };
        let riff = |chunks: &[Vec<u8>]| {
            let body: Vec<u8> = [b"WEBP".to_vec()].iter().chain(chunks).flatten().copied().collect();
            let mut f = b"RIFF".to_vec();
            f.extend_from_slice(&u32::try_from(body.len()).unwrap().to_le_bytes());
            f.extend(body);
            f
        };
        let header = |flags: u8| chunk(b"VP8X", &[flags, 0, 0, 0, 16, 0, 0, 8, 0, 0]);
        let pixels = chunk(b"VP8L", b"\x2f\x10\x00\x00pixels!");
        let tagged = riff(&[
            header(0x08 | 0x04 | 0x20),
            chunk(b"ICCP", b"colour"),
            pixels.clone(),
            chunk(b"EXIF", &camera_tiff(3, true)),
            chunk(b"XMP ", b"<x:xmpmeta>secret</x:xmpmeta>"),
            chunk(b"C2PA", b"GPS secret content credentials"), // the code review: not on the list, so it goes
        ]);
        let clean = strip("image/webp", &tagged).unwrap();
        assert_eq!(
            clean,
            riff(&[
                header(0x08 | 0x20),
                chunk(b"ICCP", b"colour"),
                pixels.clone(),
                chunk(b"EXIF", &orientation_only(3))
            ])
        );
        assert!(!says_where(&clean));

        let upright = riff(&[header(0x08 | 0x20), pixels.clone(), chunk(b"EXIF", &camera_tiff(1, false))]);
        assert_eq!(strip("image/webp", &upright).unwrap(), riff(&[header(0x20), pixels]), "nothing to say: no EXIF");
    }

    /// The design review: an animated WebP stays animated: ANIM and its frames pass, only EXIF and XMP go.
    #[test]
    fn an_animated_webp_keeps_its_frames() {
        let chunk = |kind: &[u8], data: &[u8]| {
            let mut c = kind.to_vec();
            c.extend_from_slice(&u32::try_from(data.len()).unwrap().to_le_bytes());
            c.extend_from_slice(data);
            if data.len() % 2 == 1 {
                c.push(0);
            }
            c
        };
        let riff = |chunks: &[Vec<u8>]| {
            let body: Vec<u8> = [b"WEBP".to_vec()].iter().chain(chunks).flatten().copied().collect();
            let mut f = b"RIFF".to_vec();
            f.extend_from_slice(&u32::try_from(body.len()).unwrap().to_le_bytes());
            f.extend(body);
            f
        };
        let header = |flags: u8| chunk(b"VP8X", &[flags, 0, 0, 0, 16, 0, 0, 8, 0, 0]);
        let anim = chunk(b"ANIM", &[0, 0, 0, 0, 0, 0]);
        let frame = |n: u8| chunk(b"ANMF", &[0, 0, 0, 0, 0, 0, 15, 0, 0, 7, 0, 0, 100, 0, 0, 0, b'f', n]);
        let animated = riff(&[
            header(0x02 | 0x08 | 0x04),
            anim.clone(),
            frame(1),
            frame(2),
            chunk(b"EXIF", &camera_tiff(1, true)),
            chunk(b"XMP ", b"<x:xmpmeta>secret</x:xmpmeta>"),
        ]);
        let clean = strip("image/webp", &animated).unwrap();
        assert_eq!(clean, riff(&[header(0x02), anim, frame(1), frame(2)]), "still animated; no EXIF, no XMP");
        assert!(!says_where(&clean));
    }

    #[test]
    fn a_gif_keeps_its_frames_and_its_loop_and_loses_comments() {
        let frame = || image::Frame::new(image::RgbaImage::from_pixel(4, 4, image::Rgba([200, 10, 10, 255])));
        let mut plain = Vec::new();
        {
            let mut encoder = image::codecs::gif::GifEncoder::new(&mut plain);
            encoder.set_repeat(image::codecs::gif::Repeat::Infinite).unwrap();
            encoder.encode_frames([frame(), frame()]).unwrap();
        }
        let screen_end = 13 + if plain[10] & 0x80 == 0 { 0 } else { 3 << ((plain[10] & 7) + 1) };
        let mut tagged = plain[..screen_end].to_vec();
        tagged.extend_from_slice(b"\x21\xfe\x06secret\x00");
        tagged.extend_from_slice(b"\x21\xff\x0bXMP DataXMP\x06secret\x00");
        tagged.extend_from_slice(&plain[screen_end..]);
        let clean = strip("image/gif", &tagged).unwrap();
        assert_eq!(clean, plain, "the frames and the loop, byte for byte");
        assert!(clean.windows(11).any(|w| w == b"NETSCAPE2.0"));
    }
}
