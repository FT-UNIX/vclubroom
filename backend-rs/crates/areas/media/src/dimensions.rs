//! An upload's width and height, read from its header (E62-S03), so the app can reserve the right box before the
//! file loads. JPEG, PNG, GIF and WebP images; MP4 and `WebM` videos.
//!
//! [`measure`] reads only parts of the file, through a reader it is given (ranged GETs on the object store): at most
//! [`MAX_READS`] reads and [`MAX_BYTES`] in all. The parsers ask for the bytes they need next, so an MP4 whose `moov`
//! comes after a large `mdat` costs a read at the box that follows, not the whole file. Sides are as the browser shows
//! them: a JPEG's EXIF orientation 5–8 and an MP4 track's 90° or 270° rotation swap them. A size that is 0 or above
//! [`MAX_SIDE`] is treated as unknown, so a lying header can't make the app reserve a huge box.

use std::future::Future;
use std::ops::Range;

/// The largest width or height kept, for images and video alike. The app only uses the ratio, so this is just to stop
/// nonsense from a lying or broken header: it's above any real camera's output, phone panoramas included (they can
/// pass 16384 px wide).
pub const MAX_SIDE: u32 = 32_768;
/// The most reads one measurement makes.
pub const MAX_READS: usize = 3;
/// The most bytes one measurement reads.
pub const MAX_BYTES: u64 = 1024 * 1024;
/// The first read: enough for any image's header but a JPEG's after large EXIF or ICC segments, and for an MP4 or
/// `WebM` written for streaming.
const FIRST_READ: u64 = 64 * 1024;
/// Later reads, at the place a parser asks for: a `moov` box or a JPEG's frame header after large segments.
const LATER_READ: u64 = 256 * 1024;

/// A width and height in pixels, as displayed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Size {
    pub width: u32,
    pub height: u32,
}

impl Size {
    const fn turned(self, quarter: bool) -> Self {
        if quarter { Self { width: self.height, height: self.width } } else { self }
    }

    fn bounded(self) -> Option<Self> {
        let side = 1..=MAX_SIDE;
        (side.contains(&self.width) && side.contains(&self.height)).then_some(self)
    }
}

/// The file's size, or `Ok(None)` when it can't be told within the limits: an unknown type, a broken or unusual
/// header, or a side out of bounds. A read error is returned as is, so the caller can try again later.
///
/// # Errors
/// The reader's error.
pub async fn measure<F, Fut, E>(content_type: &str, len: u64, mut read: F) -> Result<Option<Size>, E>
where
    F: FnMut(Range<u64>) -> Fut,
    Fut: Future<Output = Result<Vec<u8>, E>>,
{
    let Some(format) = Format::of(content_type) else { return Ok(None) };
    let mut file = File { len, chunks: Vec::new() };
    let mut want = 0..FIRST_READ.min(len);
    let mut spent = 0;
    for _ in 0..MAX_READS {
        let n = want.end - want.start;
        if n == 0 || spent + n > MAX_BYTES {
            return Ok(None);
        }
        let bytes = read(want.clone()).await?;
        if bytes.len() as u64 != n {
            return Ok(None);
        }
        spent += n;
        file.chunks.push((want.start, bytes));
        match format.parse(&file) {
            Ok(size) => return Ok(size.bounded()),
            Err(Stop::Unknown) => return Ok(None),
            Err(Stop::Need(need)) => {
                want = need.start..(need.start + LATER_READ).max(need.end).min(len).min(need.start + MAX_BYTES - spent);
                if want.end < need.end {
                    return Ok(None);
                }
            }
        }
    }
    Ok(None)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Format {
    Jpeg,
    Png,
    Gif,
    WebP,
    Mp4,
    WebM,
}

impl Format {
    fn of(content_type: &str) -> Option<Self> {
        Some(match content_type {
            "image/jpeg" => Self::Jpeg,
            "image/png" => Self::Png,
            "image/gif" => Self::Gif,
            "image/webp" => Self::WebP,
            "video/mp4" => Self::Mp4,
            "video/webm" => Self::WebM,
            _ => return None,
        })
    }

    fn parse(self, file: &File) -> Parsed<Size> {
        match self {
            Self::Jpeg => jpeg(file),
            Self::Png => png(file),
            Self::Gif => gif(file),
            Self::WebP => webp(file),
            Self::Mp4 => mp4(file),
            Self::WebM => webm(file),
        }
    }
}

/// Why a parser stopped without a size.
#[derive(Debug, PartialEq, Eq)]
enum Stop {
    /// These bytes haven't been read yet.
    Need(Range<u64>),
    /// Not a header this can read.
    Unknown,
}

type Parsed<T> = Result<T, Stop>;

/// The parts of the file read so far. The parsers start over after each read, which costs nothing next to a read.
struct File {
    len: u64,
    chunks: Vec<(u64, Vec<u8>)>,
}

impl File {
    /// `n` bytes at `at`, if they were read; past the end of the file is [`Stop::Unknown`].
    fn at(&self, at: u64, n: u64) -> Parsed<&[u8]> {
        let end = at.checked_add(n).filter(|&end| end <= self.len).ok_or(Stop::Unknown)?;
        for (start, bytes) in &self.chunks {
            if at >= *start && end <= start + bytes.len() as u64 {
                let from = usize::try_from(at - start).map_err(|_| Stop::Unknown)?;
                let to = usize::try_from(end - start).map_err(|_| Stop::Unknown)?;
                return Ok(&bytes[from..to]);
            }
        }
        Err(Stop::Need(at..end))
    }
}

fn be16(b: &[u8]) -> u32 {
    u32::from(u16::from_be_bytes([b[0], b[1]]))
}

fn be32(b: &[u8]) -> u32 {
    u32::from_be_bytes([b[0], b[1], b[2], b[3]])
}

fn le16(b: &[u8]) -> u32 {
    u32::from(u16::from_le_bytes([b[0], b[1]]))
}

fn le24(b: &[u8]) -> u32 {
    u32::from_le_bytes([b[0], b[1], b[2], 0])
}

fn png(f: &File) -> Parsed<Size> {
    let h = f.at(0, 24)?;
    if h[..8] != *b"\x89PNG\r\n\x1a\n" || h[12..16] != *b"IHDR" {
        return Err(Stop::Unknown);
    }
    Ok(Size { width: be32(&h[16..20]), height: be32(&h[20..24]) })
}

fn gif(f: &File) -> Parsed<Size> {
    let h = f.at(0, 10)?;
    if h[..6] != *b"GIF87a" && h[..6] != *b"GIF89a" {
        return Err(Stop::Unknown);
    }
    Ok(Size { width: le16(&h[6..8]), height: le16(&h[8..10]) })
}

fn webp(f: &File) -> Parsed<Size> {
    let h = f.at(0, 16)?;
    if h[..4] != *b"RIFF" || h[8..12] != *b"WEBP" {
        return Err(Stop::Unknown);
    }
    match &h[12..16] {
        b"VP8 " => {
            let b = f.at(20, 10)?;
            if b[3..6] != [0x9d, 0x01, 0x2a] {
                return Err(Stop::Unknown);
            }
            Ok(Size { width: le16(&b[6..8]) & 0x3fff, height: le16(&b[8..10]) & 0x3fff })
        }
        b"VP8L" => {
            let b = f.at(20, 5)?;
            if b[0] != 0x2f {
                return Err(Stop::Unknown);
            }
            let bits = u32::from_le_bytes([b[1], b[2], b[3], b[4]]);
            Ok(Size { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 })
        }
        b"VP8X" => {
            let b = f.at(24, 6)?;
            Ok(Size { width: le24(&b[0..3]) + 1, height: le24(&b[3..6]) + 1 })
        }
        _ => Err(Stop::Unknown),
    }
}

/// Walks the segments to the frame header (SOF), noting an EXIF orientation on the way.
fn jpeg(f: &File) -> Parsed<Size> {
    if f.at(0, 2)? != [0xff, 0xd8] {
        return Err(Stop::Unknown);
    }
    let mut at = 2;
    let mut quarter = false;
    loop {
        let m = f.at(at, 2)?;
        if m[0] != 0xff {
            return Err(Stop::Unknown);
        }
        match m[1] {
            0xff => {
                at += 1; // fill byte
                continue;
            }
            0x01 | 0xd0..=0xd7 => {
                at += 2; // no length
                continue;
            }
            0xd9 | 0xda => return Err(Stop::Unknown), // the end, or image data before any frame header
            _ => {}
        }
        let len = u64::from(be16(f.at(at + 2, 2)?));
        if len < 2 {
            return Err(Stop::Unknown);
        }
        match m[1] {
            0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf => {
                let b = f.at(at + 5, 4)?;
                return Ok(Size { width: be16(&b[2..4]), height: be16(&b[0..2]) }.turned(quarter));
            }
            0xe1 => {
                if let Some(o) = exif_orientation(f.at(at + 4, len - 2)?) {
                    quarter = (5..=8).contains(&o);
                }
            }
            _ => {}
        }
        at += 2 + len;
    }
}

/// The orientation tag (0x0112) in an APP1 segment's first IFD, if it's EXIF and has one.
fn exif_orientation(app1: &[u8]) -> Option<u16> {
    let tiff = app1.strip_prefix(b"Exif\0\0")?;
    let big = match tiff.get(..4)? {
        b"MM\0*" => true,
        b"II*\0" => false,
        _ => return None,
    };
    let u16_at = |i: usize| {
        let b = tiff.get(i..i + 2)?;
        Some(if big { u16::from_be_bytes([b[0], b[1]]) } else { u16::from_le_bytes([b[0], b[1]]) })
    };
    let u32_at = |i: usize| {
        let b = tiff.get(i..i + 4)?;
        let b = [b[0], b[1], b[2], b[3]];
        Some(if big { u32::from_be_bytes(b) } else { u32::from_le_bytes(b) })
    };
    let ifd = usize::try_from(u32_at(4)?).ok()?;
    let count = usize::from(u16_at(ifd)?);
    (0..count).map(|i| ifd + 2 + i * 12).find(|&e| u16_at(e) == Some(0x0112)).and_then(|e| u16_at(e + 8))
}

/// An MP4 box: its type, where its body starts and where it ends.
struct Mp4Box {
    kind: [u8; 4],
    body: u64,
    end: u64,
}

fn mp4_box(f: &File, at: u64, limit: u64) -> Parsed<Mp4Box> {
    let h = f.at(at, 8)?;
    let kind = [h[4], h[5], h[6], h[7]];
    let (header, size) = match be32(&h[..4]) {
        0 => (8, limit - at), // to the end
        1 => {
            let b = f.at(at + 8, 8)?;
            (16, u64::from_be_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]))
        }
        size => (8, u64::from(size)),
    };
    let end = at.checked_add(size).filter(|&end| size >= header && end <= limit).ok_or(Stop::Unknown)?;
    Ok(Mp4Box { kind, body: at + header, end })
}

/// The top-level boxes by their sizes to `moov`, then its tracks to the first with a picture (audio tracks have
/// none), reading only each box's header and the track header (`tkhd`).
fn mp4(f: &File) -> Parsed<Size> {
    let mut at = 0;
    let moov = loop {
        if at >= f.len {
            return Err(Stop::Unknown);
        }
        let b = mp4_box(f, at, f.len)?;
        if at == 0 && b.kind != *b"ftyp" {
            return Err(Stop::Unknown);
        }
        if b.kind == *b"moov" {
            break b;
        }
        at = b.end;
    };
    let mut at = moov.body;
    while at < moov.end {
        let trak = mp4_box(f, at, moov.end)?;
        if trak.kind == *b"trak" {
            let mut child = trak.body;
            while child < trak.end {
                let b = mp4_box(f, child, trak.end)?;
                if b.kind == *b"tkhd" {
                    if let Some(size) = tkhd(f, &b)? {
                        return Ok(size);
                    }
                    break;
                }
                child = b.end;
            }
        }
        at = trak.end;
    }
    Err(Stop::Unknown)
}

/// A track header's size, turned by its matrix; None for a track with no picture.
fn tkhd(f: &File, b: &Mp4Box) -> Parsed<Option<Size>> {
    let (matrix, sides) =
        if f.at(b.body, 1)?[0] == 1 { (b.body + 52, b.body + 88) } else { (b.body + 40, b.body + 76) };
    if sides + 8 > b.end {
        return Err(Stop::Unknown);
    }
    let m = f.at(matrix, 36)?;
    let s = f.at(sides, 8)?;
    let fixed = |v: u32| v.saturating_add(0x8000) >> 16; // 16.16 fixed point, rounded; a crafted one can't overflow
    let size = Size { width: fixed(be32(&s[..4])), height: fixed(be32(&s[4..])) };
    if size.width == 0 || size.height == 0 {
        return Ok(None);
    }
    // The matrix's a and d are 0 for a quarter turn either way.
    Ok(Some(size.turned(be32(&m[..4]) == 0 && be32(&m[16..20]) == 0)))
}

/// An EBML element: its ID, where its body starts and where it ends (its parent's end when its size is unknown).
struct Element {
    id: u32,
    body: u64,
    end: u64,
}

const EBML: u32 = 0x1a45_dfa3;
const SEGMENT: u32 = 0x1853_8067;
const TRACKS: u32 = 0x1654_ae6b;
const CLUSTER: u32 = 0x1f43_b675;
const TRACK_ENTRY: u32 = 0xae;
const TRACK_TYPE: u32 = 0x83;
const VIDEO: u32 = 0xe0;
const PIXEL_WIDTH: u32 = 0xb0;
const PIXEL_HEIGHT: u32 = 0xba;
const DISPLAY_WIDTH: u32 = 0x54b0;
const DISPLAY_HEIGHT: u32 = 0x54ba;
const DISPLAY_UNIT: u32 = 0x54b2;

fn element(f: &File, at: u64, limit: u64) -> Parsed<Element> {
    let first = f.at(at, 1)?[0];
    let id_len = u64::from(first.leading_zeros()) + 1;
    if id_len > 4 {
        return Err(Stop::Unknown);
    }
    let id = f.at(at, id_len)?.iter().fold(0, |v, &b| v << 8 | u32::from(b));
    let first = f.at(at + id_len, 1)?[0];
    let size_len = u64::from(first.leading_zeros()) + 1;
    if size_len > 8 {
        return Err(Stop::Unknown);
    }
    let b = f.at(at + id_len, size_len)?;
    let size = b[1..].iter().fold(u64::from(first) & (0xff >> size_len), |v, &b| v << 8 | u64::from(b));
    let body = at + id_len + size_len;
    let unknown = size == (1 << (7 * size_len)) - 1; // all ones
    let end = if unknown { Some(limit) } else { body.checked_add(size).filter(|&end| end <= limit) };
    Ok(Element { id, body, end: end.ok_or(Stop::Unknown)? })
}

fn uint(f: &File, e: &Element) -> Parsed<u64> {
    let n = e.end - e.body;
    if n > 8 {
        return Err(Stop::Unknown);
    }
    Ok(f.at(e.body, n)?.iter().fold(0, |v, &b| v << 8 | u64::from(b)))
}

fn side(v: Option<u64>) -> Option<u32> {
    v.and_then(|v| u32::try_from(v).ok())
}

/// The segment's children to `Tracks` (written before the first cluster), then its first video track's size: the
/// display size when it's given in pixels, else the coded size.
fn webm(f: &File) -> Parsed<Size> {
    let header = element(f, 0, f.len)?;
    let segment = element(f, header.end, f.len)?;
    if header.id != EBML || segment.id != SEGMENT {
        return Err(Stop::Unknown);
    }
    let mut at = segment.body;
    while at < segment.end {
        let e = element(f, at, segment.end)?;
        match e.id {
            TRACKS => return webm_tracks(f, &e),
            CLUSTER => return Err(Stop::Unknown),
            _ => at = e.end,
        }
    }
    Err(Stop::Unknown)
}

fn webm_tracks(f: &File, tracks: &Element) -> Parsed<Size> {
    let mut at = tracks.body;
    while at < tracks.end {
        let entry = element(f, at, tracks.end)?;
        at = entry.end;
        if entry.id != TRACK_ENTRY {
            continue;
        }
        let (mut kind, mut video) = (None, None);
        let mut child = entry.body;
        while child < entry.end {
            let e = element(f, child, entry.end)?;
            match e.id {
                TRACK_TYPE => kind = Some(uint(f, &e)?),
                VIDEO => video = Some(e.body..e.end),
                _ => {}
            }
            child = e.end;
        }
        let (Some(1), Some(video)) = (kind, video) else { continue };
        let [mut pw, mut ph, mut dw, mut dh, mut unit] = [None; 5];
        let mut child = video.start;
        while child < video.end {
            let e = element(f, child, video.end)?;
            let slot = match e.id {
                PIXEL_WIDTH => &mut pw,
                PIXEL_HEIGHT => &mut ph,
                DISPLAY_WIDTH => &mut dw,
                DISPLAY_HEIGHT => &mut dh,
                DISPLAY_UNIT => &mut unit,
                _ => {
                    child = e.end;
                    continue;
                }
            };
            *slot = Some(uint(f, &e)?);
            child = e.end;
        }
        let pixels = unit.unwrap_or(0) == 0;
        let (w, h) = if pixels && dw.is_some() && dh.is_some() { (dw, dh) } else { (pw, ph) };
        let (Some(width), Some(height)) = (side(w), side(h)) else { return Err(Stop::Unknown) };
        return Ok(Size { width, height });
    }
    Err(Stop::Unknown)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Measures `bytes`, returning the size and the ranges read.
    async fn run(content_type: &str, bytes: &[u8]) -> (Option<Size>, Vec<Range<u64>>) {
        let mut reads = Vec::new();
        let size = measure(content_type, bytes.len() as u64, |r: Range<u64>| {
            reads.push(r.clone());
            let out = bytes[usize::try_from(r.start).unwrap()..usize::try_from(r.end).unwrap()].to_vec();
            async move { Ok::<_, ()>(out) }
        })
        .await
        .unwrap();
        (size, reads)
    }

    async fn size(content_type: &str, bytes: &[u8]) -> Option<(u32, u32)> {
        run(content_type, bytes).await.0.map(|s| (s.width, s.height))
    }

    fn png_of(w: u32, h: u32) -> Vec<u8> {
        let mut b = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        b.extend(w.to_be_bytes());
        b.extend(h.to_be_bytes());
        b.extend([8, 6, 0, 0, 0, 0, 0, 0, 0]);
        b
    }

    #[tokio::test]
    async fn images_are_measured() {
        assert_eq!(size("image/png", &png_of(640, 480)).await, Some((640, 480)));

        let gif = [b"GIF89a".as_slice(), &[0x40, 0x01, 0xf0, 0x00], &[0; 10]].concat();
        assert_eq!(size("image/gif", &gif).await, Some((320, 240)));

        let riff = |chunk: &[u8], body: &[u8]| [b"RIFF\0\0\0\0WEBP", chunk, &[0; 4], body].concat();
        let lossy = riff(b"VP8 ", &[0, 0, 0, 0x9d, 0x01, 0x2a, 0x20, 0x03, 0x58, 0x02]);
        assert_eq!(size("image/webp", &lossy).await, Some((800, 600)));
        // 14 bits each of width - 1 (399) and height - 1 (299), little-endian.
        let bits: u32 = 0x18f | (0x12b << 14);
        let lossless = riff(b"VP8L", &[[0x2f].as_slice(), &bits.to_le_bytes()].concat());
        assert_eq!(size("image/webp", &lossless).await, Some((400, 300)));
        let extended = riff(b"VP8X", &[0, 0, 0, 0, 0x7f, 0x07, 0, 0x37, 0x04, 0]);
        assert_eq!(size("image/webp", &extended).await, Some((1920, 1080)));
    }

    fn segment(marker: u8, body: &[u8]) -> Vec<u8> {
        let len = u16::try_from(body.len() + 2).unwrap();
        [&[0xff, marker], len.to_be_bytes().as_slice(), body].concat()
    }

    fn exif(orientation: u16, big: bool) -> Vec<u8> {
        let u16b = |v: u16| if big { v.to_be_bytes() } else { v.to_le_bytes() };
        let u32b = |v: u32| if big { v.to_be_bytes() } else { v.to_le_bytes() };
        let mut b = b"Exif\0\0".to_vec();
        b.extend(if big { b"MM\0*" } else { b"II*\0" });
        b.extend(u32b(8));
        b.extend(u16b(2)); // two entries: something else, then the orientation
        for (tag, value) in [(0x010f, 0), (0x0112, orientation)] {
            b.extend(u16b(tag));
            b.extend(u16b(3));
            b.extend(u32b(1));
            b.extend(u16b(value));
            b.extend([0, 0]);
        }
        b
    }

    fn jpeg_of(w: u16, h: u16, before: &[Vec<u8>]) -> Vec<u8> {
        let mut b = vec![0xff, 0xd8];
        for s in before {
            b.extend(s);
        }
        b.extend(segment(0xc2, &[[8].as_slice(), &h.to_be_bytes(), &w.to_be_bytes(), &[3]].concat()));
        b.extend([0xff, 0xda, 0, 2, 0xff, 0xd9]);
        b
    }

    #[tokio::test]
    async fn a_jpeg_turned_by_exif_swaps_its_sides() {
        let plain = jpeg_of(4032, 3024, &[segment(0xe0, b"JFIF\0\x01\x01")]);
        assert_eq!(size("image/jpeg", &plain).await, Some((4032, 3024)));
        for (orientation, big, want) in [(6, true, (3024, 4032)), (8, false, (3024, 4032)), (3, false, (4032, 3024))] {
            let turned = jpeg_of(4032, 3024, &[segment(0xe1, &exif(orientation, big))]);
            assert_eq!(size("image/jpeg", &turned).await, Some(want), "orientation {orientation}");
        }
    }

    #[tokio::test]
    async fn a_jpeg_frame_header_after_large_segments_takes_another_read() {
        let icc = vec![0; 60_000];
        let jpeg = jpeg_of(800, 600, &[segment(0xe2, &icc), segment(0xe2, &icc)]);
        let (got, reads) = run("image/jpeg", &jpeg).await;
        assert_eq!(got, Some(Size { width: 800, height: 600 }));
        assert_eq!(reads.len(), 2);
        assert_eq!(reads[1].start, 2 + 2 * 60_004);
    }

    fn bx(kind: [u8; 4], body: &[u8]) -> Vec<u8> {
        [u32::try_from(body.len() + 8).unwrap().to_be_bytes().as_slice(), &kind, body].concat()
    }

    /// A version 0 track header with this matrix's a, b, c, d and these sides.
    fn tkhd_of(abcd: [i32; 4], width: u32, height: u32) -> Vec<u8> {
        tkhd_fixed(abcd, width << 16, height << 16)
    }

    /// The same with the sides as stored, 16.16 fixed point.
    fn tkhd_fixed(abcd: [i32; 4], width: u32, height: u32) -> Vec<u8> {
        let mut body = vec![0; 40]; // version, flags, times, track ID, duration, layer, volume
        let [a, b, c, d] = abcd.map(i32::to_be_bytes);
        for part in [a, b, [0; 4], c, d, [0; 4], [0; 4], [0; 4], 0x4000_0000_i32.to_be_bytes()] {
            body.extend(part);
        }
        body.extend(width.to_be_bytes());
        body.extend(height.to_be_bytes());
        bx(*b"tkhd", &body)
    }

    const ONE: i32 = 0x0001_0000;

    fn moov(tracks: &[Vec<u8>]) -> Vec<u8> {
        let all: Vec<u8> =
            tracks.iter().flat_map(|t| bx(*b"trak", &[t.as_slice(), &bx(*b"mdia", &[0; 500])].concat())).collect();
        bx(*b"moov", &[bx(*b"mvhd", &[0; 100]), all].concat())
    }

    #[tokio::test]
    async fn an_mp4_for_streaming_takes_one_read() {
        let audio = tkhd_of([ONE, 0, 0, ONE], 0, 0);
        let video = tkhd_of([ONE, 0, 0, ONE], 1920, 1080);
        let mp4 = [bx(*b"ftyp", b"isom\0\0\0\0"), moov(&[audio, video]), bx(*b"mdat", &[0; 1000])].concat();
        let (got, reads) = run("video/mp4", &mp4).await;
        assert_eq!(got, Some(Size { width: 1920, height: 1080 }));
        assert_eq!(reads.len(), 1);
    }

    #[tokio::test]
    async fn an_mp4_with_moov_last_reads_at_moov_and_turns_with_the_matrix() {
        let portrait = tkhd_of([0, ONE, -ONE, 0], 1920, 1080); // a phone held upright: 90°
        let mdat =
            [&1_u32.to_be_bytes(), b"mdat".as_slice(), &(3_000_016_u64).to_be_bytes(), &vec![0; 3_000_000]].concat();
        let mp4 = [bx(*b"ftyp", b"isom\0\0\0\0"), mdat, moov(&[portrait])].concat();
        let (got, reads) = run("video/mp4", &mp4).await;
        assert_eq!(got, Some(Size { width: 1080, height: 1920 }));
        assert_eq!(reads.len(), 2);
        assert_eq!(reads[1].start, 16 + 3_000_016);
        assert!(reads.iter().map(|r| r.end - r.start).sum::<u64>() <= MAX_BYTES);
    }

    #[tokio::test]
    async fn crafted_sizes_at_the_integer_limits_are_unknown_not_a_panic() {
        let ftyp = bx(*b"ftyp", b"isom\0\0\0\0");
        // Sides of u32::MAX in 16.16: rounding them must not overflow.
        let huge = moov(&[tkhd_fixed([ONE, 0, 0, ONE], u32::MAX, u32::MAX)]);
        assert_eq!(size("video/mp4", &[ftyp.clone(), huge].concat()).await, None);
        // A box claiming u64::MAX bytes (64-bit size), and one claiming u32::MAX (32-bit).
        let largest = [&1_u32.to_be_bytes(), b"mdat".as_slice(), &u64::MAX.to_be_bytes()].concat();
        assert_eq!(size("video/mp4", &[ftyp.clone(), largest].concat()).await, None);
        let large = [&u32::MAX.to_be_bytes(), b"moov".as_slice(), &[0; 8]].concat();
        assert_eq!(size("video/mp4", &[ftyp, large].concat()).await, None);
        // An EBML element claiming the largest size there is (7 bytes of ones but one, so not "unknown").
        let header = [&[0x1a, 0x45, 0xdf, 0xa3, 0x01], [0xff; 6].as_slice(), &[0xfe]].concat();
        assert_eq!(size("video/webm", &header).await, None);
        // A JPEG segment of the largest length, then the end of the file.
        assert_eq!(size("image/jpeg", &[0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 0, 0]).await, None);
    }

    #[tokio::test]
    async fn an_mp4_needing_more_reads_than_allowed_is_unknown() {
        // Each track's header is past the read before it: ftyp + moov header, then 300 KiB tracks.
        let audio = |n| bx(*b"trak", &[tkhd_of([ONE, 0, 0, ONE], 0, 0), bx(*b"mdia", &vec![0; n])].concat());
        let video = bx(*b"trak", &tkhd_of([ONE, 0, 0, ONE], 640, 480));
        let traks = [audio(300_000), audio(300_000), audio(300_000), video].concat();
        let mp4 = [bx(*b"ftyp", b"isom\0\0\0\0"), bx(*b"moov", &traks)].concat();
        let (got, reads) = run("video/mp4", &mp4).await;
        assert_eq!(got, None);
        assert!(reads.len() <= MAX_READS);
    }

    /// An EBML element with an 8-byte size.
    fn el(id: &[u8], body: &[u8]) -> Vec<u8> {
        let mut size = (body.len() as u64).to_be_bytes();
        size[0] = 0x01;
        [id, &size, body].concat()
    }

    fn webm_of(video: &[u8], segment_size_unknown: bool) -> Vec<u8> {
        let audio = el(&[0xae], &[el(&[0x83], &[2]), el(&[0xe1], &el(&[0xb5], &[0x47, 0x3b, 0x80, 0]))].concat());
        let video = el(&[0xae], &[el(&[0x83], &[1]), el(&[0xe0], video)].concat());
        let body =
            [el(&[0x15, 0x49, 0xa9, 0x66], &[0; 40]), el(&[0x16, 0x54, 0xae, 0x6b], &[audio, video].concat())].concat();
        let segment = if segment_size_unknown {
            [&[0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], body.as_slice()].concat()
        } else {
            el(&[0x18, 0x53, 0x80, 0x67], &body)
        };
        [el(&[0x1a, 0x45, 0xdf, 0xa3], &el(&[0x42, 0x82], b"webm")), segment].concat()
    }

    #[tokio::test]
    async fn a_webm_is_measured_from_its_video_track() {
        let coded = [el(&[0xb0], &[0x05, 0x00]), el(&[0xba], &[0x02, 0xd0])].concat();
        assert_eq!(size("video/webm", &webm_of(&coded, false)).await, Some((1280, 720)));
        assert_eq!(size("video/webm", &webm_of(&coded, true)).await, Some((1280, 720)));
        let display = [coded.as_slice(), &el(&[0x54, 0xb0], &[0x04, 0x00]), &el(&[0x54, 0xba], &[0x02, 0xd0])].concat();
        assert_eq!(size("video/webm", &webm_of(&display, false)).await, Some((1024, 720)));
        let aspect = [display.as_slice(), &el(&[0x54, 0xb2], &[3])].concat();
        assert_eq!(size("video/webm", &webm_of(&aspect, false)).await, Some((1280, 720)));
    }

    #[tokio::test]
    async fn sizes_out_of_bounds_and_broken_headers_are_unknown() {
        assert_eq!(size("image/png", &png_of(0, 480)).await, None);
        assert_eq!(size("image/png", &png_of(MAX_SIDE + 1, 480)).await, None);
        assert_eq!(size("image/png", &png_of(MAX_SIDE, 1)).await, Some((MAX_SIDE, 1)));
        assert_eq!(size("image/png", &png_of(20_000, 3_000)).await, Some((20_000, 3_000)), "a phone panorama");
        assert_eq!(size("image/png", &png_of(640, 480)[..20]).await, None);
        assert_eq!(size("image/jpeg", &png_of(640, 480)).await, None);
        assert_eq!(size("audio/mpeg", &png_of(640, 480)).await, None);
        assert_eq!(size("video/mp4", &[0; 4]).await, None);
        // A box claiming more than the file holds.
        let lying = [bx(*b"ftyp", b"isom"), [0x7f, 0xff, 0xff, 0xff].to_vec(), b"moov".to_vec()].concat();
        assert_eq!(size("video/mp4", &lying).await, None);
        // A JPEG whose image data starts before any frame header.
        assert_eq!(size("image/jpeg", &[0xff, 0xd8, 0xff, 0xda, 0, 2]).await, None);
    }

    #[tokio::test]
    async fn a_read_error_is_returned_for_a_later_try() {
        let got = measure("image/png", 100, |_| async { Err::<Vec<u8>, _>("store down") }).await;
        assert_eq!(got, Err("store down"));
    }
}
