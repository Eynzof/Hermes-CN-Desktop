// Cross-platform universal clipboard image & image-file reader.
//
// Complements the browser paste event and `tauri-plugin-clipboard-manager`
// (which only decodes raw TIFF/DIB bitmaps via `arboard`) so Cmd+V / Ctrl+V
// seamlessly handles real-world clipboard formats written by Finder/Explorer,
// WeChat, QQ, Feishu/DingTalk, Snipaste, CleanShot X, macOS Cmd+Shift+Ctrl+4,
// and browsers:
//
// 1. OS file references (`public.file-url` / `NSFilenamesPboardType` on macOS,
//    `CF_HDROP` on Windows, `text/uri-list` on Linux): validated regular image
//    files <= 25 MiB. Web-native raster formats (PNG/JPEG/WebP/GIF/BMP) pass
//    through as paths with zero re-encoding; non-web raster formats
//    (TIFF/HEIC/HEIF) are converted to PNG bytes so both WebView previews and
//    Core/Group-Chat attachment pipelines accept them reliably.
// 2. Native raw image pasteboard data: preserves PNG/JPEG/WebP/GIF raw bytes
//    without re-encoding, and converts TIFF/HEIC/HEIF/BMP to PNG when needed.
// 3. HTML `<img>` references (`file:///` local image paths with strict path,
//    extension, magic-byte, and size checks, plus `data:image/*` inline URLs).
// 4. Fallback to `tauri-plugin-clipboard-manager` (`read_image` -> PNG) only
//    when the clipboard does not hold a non-image file selection (preventing
//    Finder's generic document icon TIFF from being pasted as an image).

use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use base64::Engine;
use image::codecs::png::PngEncoder;
use image::{ExtendedColorType, ImageEncoder, ImageFormat};
use regex::Regex;
use serde::{Deserialize, Serialize};
use tauri_plugin_clipboard_manager::ClipboardExt;

use crate::error::AppResult;

/// Maximum accepted image file / encoded output size (25 MiB, aligned with Core's
/// `image.attach_bytes` cap).
pub const MAX_CLIPBOARD_IMAGE_BYTES: u64 = 25 * 1024 * 1024;
/// Upper bound for raw uncompressed clipboard bitmaps (e.g. Retina 5K TIFF/BMP)
/// before PNG compression; the encoded PNG output is still capped at
/// [`MAX_CLIPBOARD_IMAGE_BYTES`].
const MAX_RAW_CONVERTIBLE_BYTES: usize = 96 * 1024 * 1024;
/// Upper bound for clipboard HTML buffers scanned for `<img>` references.
const MAX_CLIPBOARD_HTML_BYTES: usize = 8 * 1024 * 1024;
/// Maximum number of image items returned from a single paste operation.
pub const MAX_CLIPBOARD_MEDIA_ITEMS: usize = 16;
/// Maximum number of raw candidate paths inspected from a file selection so an
/// accidental copy of thousands of files never stalls the UI.
const MAX_CANDIDATE_PATHS_TO_SCAN: usize = 256;
/// Maximum RGBA pixel dimension accepted by the fallback encoder.
const MAX_FALLBACK_DIMENSION: u32 = 32_768;
/// Maximum raw RGBA buffer size (256 MiB) accepted by the fallback encoder.
const MAX_FALLBACK_RGBA_BYTES: usize = 256 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardImagePayload {
    pub mime: String,
    pub filename: String,
    pub data_base64: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ClipboardMedia {
    /// One or more verified local image file paths (directly compatible with
    /// WebView preview and Core attachment pipelines: png/jpg/jpeg/webp/gif/bmp).
    Files { paths: Vec<String> },
    /// A single raw or converted clipboard image payload.
    #[serde(rename_all = "camelCase")]
    Image {
        mime: String,
        filename: String,
        data_base64: String,
    },
    /// Mixed or multi-image payload when multiple copied files include
    /// transcoded formats (e.g. multiple `.heic`/`.tiff` files or `.png` + `.heic`).
    #[serde(rename_all = "camelCase")]
    Bundle {
        paths: Vec<String>,
        images: Vec<ClipboardImagePayload>,
    },
    #[default]
    None,
}

impl ClipboardMedia {
    pub fn is_none(&self) -> bool {
        matches!(self, Self::None)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SniffedImageKind {
    Png,
    Jpeg,
    Webp,
    Gif,
    Bmp,
    Tiff,
    Heic,
}

impl SniffedImageKind {
    fn is_web_native(self) -> bool {
        matches!(
            self,
            Self::Png | Self::Jpeg | Self::Webp | Self::Gif | Self::Bmp
        )
    }

    fn mime(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Webp => "image/webp",
            Self::Gif => "image/gif",
            Self::Bmp => "image/bmp",
            Self::Tiff => "image/tiff",
            Self::Heic => "image/heic",
        }
    }

    fn extension(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpg",
            Self::Webp => "webp",
            Self::Gif => "gif",
            Self::Bmp => "bmp",
            Self::Tiff => "tiff",
            Self::Heic => "heic",
        }
    }
}

#[derive(Debug, Default)]
struct PlatformReadOutcome {
    media: ClipboardMedia,
    /// Set when the OS file-list clipboard format contained one or more
    /// non-image/oversized files or directories. Prevents falling back to
    /// platform file-icon bitmaps (such as Finder's `public.tiff` doc icon).
    saw_file_selection: bool,
}

/// Allowed image extensions for local file references copied via OS file
/// managers or `file:///` HTML tags.
pub(crate) fn is_allowed_image_extension(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "tiff" | "tif" | "heic" | "heif"
    )
}

fn is_web_native_extension(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp"
    )
}

/// Identify an image container from leading magic bytes.
pub(crate) fn sniff_image_kind(bytes: &[u8]) -> Option<SniffedImageKind> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some(SniffedImageKind::Png);
    }
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some(SniffedImageKind::Jpeg);
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some(SniffedImageKind::Gif);
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(SniffedImageKind::Webp);
    }
    if bytes.starts_with(b"BM") {
        return Some(SniffedImageKind::Bmp);
    }
    if bytes.starts_with(&[0x49, 0x49, 0x2a, 0x00])
        || bytes.starts_with(&[0x4d, 0x4d, 0x00, 0x2a])
        || bytes.starts_with(&[0x49, 0x49, 0x2b, 0x00])
        || bytes.starts_with(&[0x4d, 0x4d, 0x00, 0x2b])
    {
        return Some(SniffedImageKind::Tiff);
    }
    if crate::image_transcode::is_heic_isobmff(bytes) {
        return Some(SniffedImageKind::Heic);
    }
    None
}

/// Strip Windows extended-length verbatim path prefixes (`\\?\C:\...` -> `C:\...`,
/// `\\?\UNC\server\share\...` -> `\\server\share\...`) produced by `canonicalize()`,
/// because frontend path filters and Core expect standard user-facing paths.
pub fn normalize_display_path_str(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        let bytes = rest.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            return rest.to_string();
        }
    }
    raw.to_string()
}

fn normalize_display_path(path: &Path) -> String {
    normalize_display_path_str(&path.to_string_lossy())
}

fn converted_png_filename(path: &Path, index: usize) -> String {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("clipboard-image");
    let safe_stem: String = stem
        .chars()
        .map(|ch| match ch {
            '/' | '\\' | '\0' | '\r' | '\n' => '_',
            _ => ch,
        })
        .collect();
    let trimmed = safe_stem.trim_matches('.');
    if trimmed.is_empty() {
        format!("clipboard-image-{}.png", index + 1)
    } else {
        format!("{trimmed}.png")
    }
}

fn timestamped_clipboard_filename(ext: &str, index: usize) -> String {
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    if index == 0 {
        format!("clipboard-{millis}.{ext}")
    } else {
        format!("clipboard-{millis}-{}.{ext}", index + 1)
    }
}

fn collapse_media(paths: Vec<String>, images: Vec<ClipboardImagePayload>) -> ClipboardMedia {
    match (paths.is_empty(), images.len()) {
        (false, 0) => ClipboardMedia::Files { paths },
        (true, 1) => {
            let item = images.into_iter().next().expect("checked len == 1");
            ClipboardMedia::Image {
                mime: item.mime,
                filename: item.filename,
                data_base64: item.data_base64,
            }
        }
        (true, 0) => ClipboardMedia::None,
        _ => ClipboardMedia::Bundle { paths, images },
    }
}

fn read_header_bytes(path: &Path) -> Option<Vec<u8>> {
    let mut file = fs::File::open(path).ok()?;
    let mut buf = [0u8; 64];
    let n = file.read(&mut buf).ok()?;
    if n == 0 {
        return None;
    }
    Some(buf[..n].to_vec())
}

/// Validate candidate local paths and convert non-web raster files (TIFF/HEIC/HEIF)
/// into PNG payloads while keeping web-native raster files (PNG/JPEG/WebP/GIF/BMP)
/// untouched as filesystem paths.
pub(crate) fn resolve_candidate_image_paths(candidates: &[PathBuf]) -> (ClipboardMedia, bool) {
    let mut seen = HashSet::new();
    let mut paths = Vec::new();
    let mut images = Vec::new();
    let mut saw_any_existing_entry = false;

    for candidate in candidates.iter().take(MAX_CANDIDATE_PATHS_TO_SCAN) {
        if paths.len() + images.len() >= MAX_CLIPBOARD_MEDIA_ITEMS {
            break;
        }
        let Ok(canonical) = candidate.canonicalize() else {
            continue;
        };
        if !seen.insert(canonical.clone()) {
            continue;
        }
        let Ok(meta) = fs::metadata(&canonical) else {
            continue;
        };
        saw_any_existing_entry = true;
        if !meta.is_file() {
            continue;
        }
        let size = meta.len();
        if size == 0 || size > MAX_CLIPBOARD_IMAGE_BYTES {
            continue;
        }
        let Some(ext) = canonical
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
        else {
            continue;
        };
        if !is_allowed_image_extension(&ext) {
            continue;
        }
        let Some(head) = read_header_bytes(&canonical) else {
            continue;
        };
        let Some(sniffed) = sniff_image_kind(&head) else {
            continue;
        };

        if is_web_native_extension(&ext) && sniffed.is_web_native() {
            paths.push(normalize_display_path(&canonical));
        } else {
            let Ok(raw_bytes) = fs::read(&canonical) else {
                continue;
            };
            if raw_bytes.is_empty() || raw_bytes.len() as u64 > MAX_CLIPBOARD_IMAGE_BYTES {
                continue;
            }
            if let Some(png_bytes) = convert_bytes_to_png(&raw_bytes, sniffed) {
                if !png_bytes.is_empty() && png_bytes.len() as u64 <= MAX_CLIPBOARD_IMAGE_BYTES {
                    let filename = converted_png_filename(&canonical, images.len());
                    images.push(ClipboardImagePayload {
                        mime: "image/png".to_string(),
                        filename,
                        data_base64: base64::engine::general_purpose::STANDARD.encode(&png_bytes),
                    });
                }
            }
        }
    }

    (collapse_media(paths, images), saw_any_existing_entry)
}

/// Convert raw TIFF / HEIC / HEIF / BMP image bytes into PNG bytes so WebViews,
/// Core `image.attach_bytes`, and Group Chat all receive a universally supported
/// raster format.
pub(crate) fn convert_bytes_to_png(bytes: &[u8], kind: SniffedImageKind) -> Option<Vec<u8>> {
    if bytes.is_empty() || bytes.len() > MAX_RAW_CONVERTIBLE_BYTES {
        return None;
    }

    if kind == SniffedImageKind::Heic {
        return crate::image_transcode::transcode_heic_to_png(
            bytes,
            MAX_CLIPBOARD_IMAGE_BYTES as usize,
        );
    }

    #[cfg(target_os = "macos")]
    {
        if let Some(png) = macos::convert_image_bytes_to_png(bytes) {
            return Some(png);
        }
    }

    if kind == SniffedImageKind::Tiff {
        let decoded = image::load_from_memory_with_format(bytes, ImageFormat::Tiff).ok()?;
        let rgba = decoded.to_rgba8();
        let (width, height) = rgba.dimensions();
        return encode_rgba_to_png(rgba.as_raw(), width, height);
    }

    None
}

/// Encode raw RGBA8 pixel buffers into PNG bytes (used by TIFF fallback and the
/// `tauri-plugin-clipboard-manager` RGBA fallback).
pub(crate) fn encode_rgba_to_png(rgba: &[u8], width: u32, height: u32) -> Option<Vec<u8>> {
    if width == 0
        || height == 0
        || width > MAX_FALLBACK_DIMENSION
        || height > MAX_FALLBACK_DIMENSION
    {
        return None;
    }
    let expected = (width as usize)
        .checked_mul(height as usize)?
        .checked_mul(4)?;
    if expected == 0 || expected > MAX_FALLBACK_RGBA_BYTES || rgba.len() < expected {
        return None;
    }
    let mut out = Vec::new();
    let encoder = PngEncoder::new(&mut out);
    encoder
        .write_image(&rgba[..expected], width, height, ExtendedColorType::Rgba8)
        .ok()?;
    if out.is_empty() || out.len() as u64 > MAX_CLIPBOARD_IMAGE_BYTES {
        return None;
    }
    Some(out)
}

/// Build a `ClipboardImagePayload` from raw pasteboard image bytes, preserving
/// PNG/JPEG/WebP/GIF without re-encoding and converting TIFF/HEIC/BMP to PNG.
pub(crate) fn payload_from_raw_image_bytes(
    bytes: &[u8],
    index: usize,
) -> Option<ClipboardImagePayload> {
    if bytes.is_empty() || bytes.len() > MAX_RAW_CONVERTIBLE_BYTES {
        return None;
    }
    let kind = sniff_image_kind(bytes)?;
    match kind {
        SniffedImageKind::Png
        | SniffedImageKind::Jpeg
        | SniffedImageKind::Webp
        | SniffedImageKind::Gif => {
            if bytes.len() as u64 > MAX_CLIPBOARD_IMAGE_BYTES {
                return None;
            }
            Some(ClipboardImagePayload {
                mime: kind.mime().to_string(),
                filename: timestamped_clipboard_filename(kind.extension(), index),
                data_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
            })
        }
        SniffedImageKind::Bmp => {
            if let Some(png) = convert_bytes_to_png(bytes, kind) {
                return Some(ClipboardImagePayload {
                    mime: "image/png".to_string(),
                    filename: timestamped_clipboard_filename("png", index),
                    data_base64: base64::engine::general_purpose::STANDARD.encode(&png),
                });
            }
            if bytes.len() as u64 <= MAX_CLIPBOARD_IMAGE_BYTES {
                return Some(ClipboardImagePayload {
                    mime: "image/bmp".to_string(),
                    filename: timestamped_clipboard_filename("bmp", index),
                    data_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
                });
            }
            None
        }
        SniffedImageKind::Tiff | SniffedImageKind::Heic => {
            let png = convert_bytes_to_png(bytes, kind)?;
            if png.is_empty() || png.len() as u64 > MAX_CLIPBOARD_IMAGE_BYTES {
                return None;
            }
            Some(ClipboardImagePayload {
                mime: "image/png".to_string(),
                filename: timestamped_clipboard_filename("png", index),
                data_base64: base64::engine::general_purpose::STANDARD.encode(&png),
            })
        }
    }
}

/// Parse an RFC 2483 `text/uri-list` buffer (used on Linux X11/Wayland) into
/// local filesystem paths.
pub fn parse_uri_list(raw: &str) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some(path) = parse_file_url_to_path(trimmed) {
            paths.push(path);
        }
    }
    paths
}

pub(crate) fn parse_file_url_to_path(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return None;
    }
    let parsed = url::Url::parse(trimmed).ok()?;
    if !parsed.scheme().eq_ignore_ascii_case("file") {
        return None;
    }
    // Reject non-local hostnames (only empty host or localhost is allowed).
    if let Some(host) = parsed.host_str() {
        if !host.is_empty() && !host.eq_ignore_ascii_case("localhost") {
            return None;
        }
    }
    parsed.to_file_path().ok()
}

fn decode_html_attr_entities(raw: &str) -> String {
    raw.replace("&amp;", "&")
        .replace("&#38;", "&")
        .replace("&#x26;", "&")
        .replace("&#X26;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
}

fn img_tag_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?is)<img\b[^>]*>").expect("valid img tag regex"))
}

fn src_attr_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?is)\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))"#)
            .expect("valid src attr regex")
    })
}

fn decode_data_image_url(src: &str, index: usize) -> Option<ClipboardImagePayload> {
    let rest = src.strip_prefix("data:").or_else(|| {
        if src.len() >= 5 && src[..5].eq_ignore_ascii_case("data:") {
            Some(&src[5..])
        } else {
            None
        }
    })?;
    let (meta, payload) = rest.split_once(',')?;
    let mut parts = meta.split(';');
    let mime = parts.next()?.trim().to_ascii_lowercase();
    if !mime.starts_with("image/") || mime == "image/svg+xml" {
        return None;
    }
    let is_base64 = parts.any(|p| p.trim().eq_ignore_ascii_case("base64"));
    if !is_base64 {
        return None;
    }
    let compact: String = payload
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    // Bound encoded length before decoding to avoid allocating giant buffers.
    let max_b64_len = (MAX_CLIPBOARD_IMAGE_BYTES as usize).div_ceil(3) * 4 + 4;
    if compact.is_empty() || compact.len() > max_b64_len {
        return None;
    }
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(compact.as_bytes())
        .ok()?;
    payload_from_raw_image_bytes(&decoded, index)
}

/// Extract validated image files (`<img src="file:///...">`) and inline raster
/// data URLs (`<img src="data:image/...;base64,...">`) from clipboard HTML.
pub(crate) fn resolve_html_clipboard_media(html: &str) -> ClipboardMedia {
    if html.is_empty() || html.len() > MAX_CLIPBOARD_HTML_BYTES {
        return ClipboardMedia::None;
    }
    let mut file_candidates = Vec::new();
    let mut inline_images = Vec::new();

    for tag_match in img_tag_regex().find_iter(html) {
        if file_candidates.len() + inline_images.len() >= MAX_CLIPBOARD_MEDIA_ITEMS * 2 {
            break;
        }
        let Some(cap) = src_attr_regex().captures(tag_match.as_str()) else {
            continue;
        };
        let raw_src = cap
            .get(1)
            .or_else(|| cap.get(2))
            .or_else(|| cap.get(3))
            .map(|m| m.as_str())
            .unwrap_or("");
        let src = decode_html_attr_entities(raw_src.trim());
        if src.is_empty() {
            continue;
        }
        if src.len() >= 7 && src[..7].eq_ignore_ascii_case("file://") {
            if let Some(path) = parse_file_url_to_path(&src) {
                file_candidates.push(path);
            }
        } else if src.len() >= 5
            && src[..5].eq_ignore_ascii_case("data:")
            && inline_images.len() < MAX_CLIPBOARD_MEDIA_ITEMS
        {
            if let Some(payload) = decode_data_image_url(&src, inline_images.len()) {
                inline_images.push(payload);
            }
        }
    }

    let (file_media, _) = if file_candidates.is_empty() {
        (ClipboardMedia::None, false)
    } else {
        resolve_candidate_image_paths(&file_candidates)
    };

    if inline_images.is_empty() {
        return file_media;
    }

    match file_media {
        ClipboardMedia::None => collapse_media(Vec::new(), inline_images),
        ClipboardMedia::Files { paths } => {
            let remaining = MAX_CLIPBOARD_MEDIA_ITEMS.saturating_sub(paths.len());
            inline_images.truncate(remaining);
            collapse_media(paths, inline_images)
        }
        ClipboardMedia::Image {
            mime,
            filename,
            data_base64,
        } => {
            let mut all = vec![ClipboardImagePayload {
                mime,
                filename,
                data_base64,
            }];
            let remaining = MAX_CLIPBOARD_MEDIA_ITEMS.saturating_sub(all.len());
            all.extend(inline_images.into_iter().take(remaining));
            collapse_media(Vec::new(), all)
        }
        ClipboardMedia::Bundle { paths, mut images } => {
            let remaining = MAX_CLIPBOARD_MEDIA_ITEMS.saturating_sub(paths.len() + images.len());
            images.extend(inline_images.into_iter().take(remaining));
            collapse_media(paths, images)
        }
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use std::path::PathBuf;

    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::AnyObject;
    use objc2::{AnyThread, ClassType};
    use objc2_app_kit::{
        NSBitmapImageFileType, NSBitmapImageRep, NSImage, NSPasteboard, NSPasteboardTypeHTML,
        NSPasteboardTypePNG, NSPasteboardTypeTIFF, NSPasteboardURLReadingFileURLsOnlyKey,
    };
    use objc2_foundation::{ns_string, NSArray, NSData, NSDictionary, NSNumber, NSString, NSURL};

    use super::{
        collapse_media, payload_from_raw_image_bytes, resolve_candidate_image_paths,
        resolve_html_clipboard_media, ClipboardMedia, PlatformReadOutcome,
        MAX_CLIPBOARD_HTML_BYTES, MAX_CLIPBOARD_MEDIA_ITEMS, MAX_RAW_CONVERTIBLE_BYTES,
    };

    pub(super) fn convert_image_bytes_to_png(bytes: &[u8]) -> Option<Vec<u8>> {
        if bytes.is_empty() || bytes.len() > MAX_RAW_CONVERTIBLE_BYTES {
            return None;
        }
        autoreleasepool(|_| {
            let data = NSData::with_bytes(bytes);
            if let Some(rep) = NSBitmapImageRep::imageRepWithData(&data) {
                let props = NSDictionary::new();
                if let Some(png) = unsafe {
                    rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &props)
                } {
                    return Some(png.to_vec());
                }
            }
            // Fallback through NSImage (handles HEIC/HEIF and multi-rep images
            // when NSBitmapImageRep::imageRepWithData declines them directly).
            let image = NSImage::initWithData(NSImage::alloc(), &data)?;
            let tiff = image.TIFFRepresentation()?;
            let rep = NSBitmapImageRep::imageRepWithData(&tiff)?;
            let props = NSDictionary::new();
            let png = unsafe {
                rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &props)
            }?;
            Some(png.to_vec())
        })
    }

    fn read_file_urls_from_pasteboard(pasteboard: &NSPasteboard) -> Vec<PathBuf> {
        let mut paths = Vec::new();
        let class_array = NSArray::from_slice(&[NSURL::class()]);
        let flag = NSNumber::new_bool(true);
        let options = NSDictionary::from_slices(
            &[unsafe { NSPasteboardURLReadingFileURLsOnlyKey }],
            &[flag.as_ref() as &AnyObject],
        );
        if let Some(objects) =
            unsafe { pasteboard.readObjectsForClasses_options(&class_array, Some(&options)) }
        {
            for obj in objects {
                if let Ok(url) = obj.downcast::<NSURL>() {
                    // Resolve macOS file-reference URLs (`file:///.file/id=...`) to
                    // canonical POSIX paths before inspecting the filesystem.
                    let resolved_url = url.filePathURL().unwrap_or(url);
                    if let Some(path) = resolved_url.path() {
                        paths.push(PathBuf::from(path.to_string()));
                    }
                }
            }
        }

        if !paths.is_empty() {
            return paths;
        }

        // Legacy fallback: some macOS IM clients still populate NSFilenamesPboardType.
        if let Some(plist) = pasteboard.propertyListForType(ns_string!("NSFilenamesPboardType")) {
            if let Ok(array) = plist.downcast::<NSArray<AnyObject>>() {
                for item in array {
                    if let Ok(ns_str) = item.downcast::<NSString>() {
                        let s = ns_str.to_string();
                        if !s.is_empty() {
                            paths.push(PathBuf::from(s));
                        }
                    }
                }
            }
        }

        paths
    }

    fn read_raw_image_data_from_pasteboard(pasteboard: &NSPasteboard) -> ClipboardMedia {
        // Preferred UTI order: lossless / zero-reencode web formats first,
        // then macOS TIFF/HEIC/BMP formats converted cleanly to PNG.
        let ordered_types: [&NSString; 8] = [
            unsafe { NSPasteboardTypePNG },
            ns_string!("public.jpeg"),
            ns_string!("org.webmproject.webp"),
            ns_string!("com.compuserve.gif"),
            unsafe { NSPasteboardTypeTIFF },
            ns_string!("public.heic"),
            ns_string!("public.heif"),
            ns_string!("com.microsoft.bmp"),
        ];

        let mut payloads = Vec::new();
        if let Some(items) = pasteboard.pasteboardItems() {
            for item in items {
                if payloads.len() >= MAX_CLIPBOARD_MEDIA_ITEMS {
                    break;
                }
                for uti in ordered_types {
                    let Some(data) = item.dataForType(uti) else {
                        continue;
                    };
                    if data.is_empty() || data.len() > MAX_RAW_CONVERTIBLE_BYTES {
                        continue;
                    }
                    let bytes = data.to_vec();
                    if let Some(payload) = payload_from_raw_image_bytes(&bytes, payloads.len()) {
                        payloads.push(payload);
                        break;
                    }
                }
            }
        }

        if !payloads.is_empty() {
            return collapse_media(Vec::new(), payloads);
        }

        for uti in ordered_types {
            let Some(data) = pasteboard.dataForType(uti) else {
                continue;
            };
            if data.is_empty() || data.len() > MAX_RAW_CONVERTIBLE_BYTES {
                continue;
            }
            let bytes = data.to_vec();
            if let Some(payload) = payload_from_raw_image_bytes(&bytes, 0) {
                return collapse_media(Vec::new(), vec![payload]);
            }
        }

        ClipboardMedia::None
    }

    fn read_html_from_pasteboard(pasteboard: &NSPasteboard) -> Option<String> {
        let html_type = unsafe { NSPasteboardTypeHTML };
        if let Some(s) = pasteboard.stringForType(html_type) {
            let text = s.to_string();
            if !text.is_empty() && text.len() <= MAX_CLIPBOARD_HTML_BYTES {
                return Some(text);
            }
        }
        let data = pasteboard.dataForType(html_type)?;
        if data.is_empty() || data.len() > MAX_CLIPBOARD_HTML_BYTES {
            return None;
        }
        Some(String::from_utf8_lossy(&data.to_vec()).into_owned())
    }

    pub(super) fn read_from_pasteboard(pasteboard: &NSPasteboard) -> PlatformReadOutcome {
        autoreleasepool(|_| {
            // 1. File URLs (`public.file-url` / `NSFilenamesPboardType`)
            let file_urls = read_file_urls_from_pasteboard(pasteboard);
            if !file_urls.is_empty() {
                let (media, saw_existing) = resolve_candidate_image_paths(&file_urls);
                if !media.is_none() {
                    return PlatformReadOutcome {
                        media,
                        saw_file_selection: true,
                    };
                }
                if saw_existing {
                    // User copied non-image files/folders or oversized files in Finder.
                    // Never fall through to Finder's `public.tiff` document icon.
                    return PlatformReadOutcome {
                        media: ClipboardMedia::None,
                        saw_file_selection: true,
                    };
                }
            }

            // 2. Raw image pasteboard data (PNG -> JPEG -> WebP -> GIF -> TIFF -> HEIC -> BMP)
            let raw_media = read_raw_image_data_from_pasteboard(pasteboard);
            if !raw_media.is_none() {
                return PlatformReadOutcome {
                    media: raw_media,
                    saw_file_selection: false,
                };
            }

            // 3. HTML `<img>` references (`file:///` local image paths & `data:image/*`)
            if let Some(html) = read_html_from_pasteboard(pasteboard) {
                let html_media = resolve_html_clipboard_media(&html);
                if !html_media.is_none() {
                    return PlatformReadOutcome {
                        media: html_media,
                        saw_file_selection: false,
                    };
                }
            }

            PlatformReadOutcome::default()
        })
    }

    pub(super) fn read_platform_clipboard_media() -> PlatformReadOutcome {
        // Safely obtain the general pasteboard; in rare headless/daemon contexts
        // `+[NSPasteboard generalPasteboard]` may return nil.
        let pasteboard: Option<Retained<NSPasteboard>> =
            unsafe { objc2::msg_send![NSPasteboard::class(), generalPasteboard] };
        let Some(pasteboard) = pasteboard else {
            return PlatformReadOutcome::default();
        };
        read_from_pasteboard(&pasteboard)
    }
}

#[cfg(target_os = "windows")]
mod windows {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use std::path::PathBuf;
    use std::ptr;
    use std::thread;
    use std::time::Duration;

    use windows_sys::Win32::Foundation::{HANDLE, HGLOBAL};
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, OpenClipboard, RegisterClipboardFormatW,
    };
    use windows_sys::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
    use windows_sys::Win32::System::Ole::CF_HDROP;
    use windows_sys::Win32::UI::Shell::DragQueryFileW;

    use super::{
        collapse_media, payload_from_raw_image_bytes, resolve_candidate_image_paths,
        resolve_html_clipboard_media, ClipboardMedia, PlatformReadOutcome,
        MAX_CANDIDATE_PATHS_TO_SCAN, MAX_CLIPBOARD_HTML_BYTES, MAX_RAW_CONVERTIBLE_BYTES,
    };

    struct ClipboardGuard;

    impl ClipboardGuard {
        fn open() -> Option<Self> {
            // Another app (e.g. screenshot tool or clipboard history) may briefly
            // hold the Win32 clipboard lock for a few milliseconds.
            for attempt in 0..5 {
                if unsafe { OpenClipboard(ptr::null_mut()) } != 0 {
                    return Some(Self);
                }
                if attempt < 4 {
                    thread::sleep(Duration::from_millis(10));
                }
            }
            None
        }
    }

    impl Drop for ClipboardGuard {
        fn drop(&mut self) {
            unsafe {
                CloseClipboard();
            }
        }
    }

    struct GlobalLockGuard {
        handle: HGLOBAL,
        ptr: *const u8,
    }

    impl GlobalLockGuard {
        fn lock(handle: HANDLE) -> Option<Self> {
            if handle.is_null() {
                return None;
            }
            let ptr = unsafe { GlobalLock(handle) };
            if ptr.is_null() {
                return None;
            }
            Some(Self {
                handle,
                ptr: ptr.cast::<u8>(),
            })
        }
    }

    impl Drop for GlobalLockGuard {
        fn drop(&mut self) {
            unsafe {
                GlobalUnlock(self.handle);
            }
        }
    }

    fn register_format(name: &str) -> Option<u32> {
        let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
        let fmt = unsafe { RegisterClipboardFormatW(wide.as_ptr()) };
        (fmt != 0).then_some(fmt)
    }

    fn read_global_bytes(format: u32, max_bytes: usize) -> Option<Vec<u8>> {
        let handle = unsafe { GetClipboardData(format) };
        if handle.is_null() {
            return None;
        }
        let size = unsafe { GlobalSize(handle) };
        if size == 0 || size > max_bytes {
            return None;
        }
        let locked = GlobalLockGuard::lock(handle)?;
        let slice = unsafe { std::slice::from_raw_parts(locked.ptr, size) };
        Some(slice.to_vec())
    }

    fn read_cf_hdrop_paths() -> Vec<PathBuf> {
        let handle = unsafe { GetClipboardData(u32::from(CF_HDROP)) };
        let Some(_lock) = GlobalLockGuard::lock(handle) else {
            return Vec::new();
        };
        // Note: never call `DragFinish` on a clipboard-owned HDROP handle.
        let count = unsafe { DragQueryFileW(handle, u32::MAX, ptr::null_mut(), 0) };
        if count == 0 {
            return Vec::new();
        }
        let mut paths = Vec::new();
        let limit = (count as usize).min(MAX_CANDIDATE_PATHS_TO_SCAN);
        for index in 0..limit {
            let len = unsafe { DragQueryFileW(handle, index as u32, ptr::null_mut(), 0) };
            if len == 0 {
                continue;
            }
            let mut buf = vec![0u16; (len as usize) + 1];
            let written =
                unsafe { DragQueryFileW(handle, index as u32, buf.as_mut_ptr(), buf.len() as u32) };
            if written > 0 {
                paths.push(PathBuf::from(OsString::from_wide(&buf[..written as usize])));
            }
        }
        paths
    }

    fn read_registered_image_bytes() -> ClipboardMedia {
        // Common Windows registered formats written by browsers, Snipaste, WeChat,
        // QQ, Office, and design tools (lossless without DIB re-encoding).
        let formats = [
            "PNG",
            "image/png",
            "image/jpeg",
            "JFIF",
            "image/webp",
            "image/gif",
        ];
        for name in formats {
            let Some(fmt) = register_format(name) else {
                continue;
            };
            let Some(bytes) = read_global_bytes(fmt, MAX_RAW_CONVERTIBLE_BYTES) else {
                continue;
            };
            if let Some(payload) = payload_from_raw_image_bytes(&bytes, 0) {
                return collapse_media(Vec::new(), vec![payload]);
            }
        }
        ClipboardMedia::None
    }

    fn read_cf_html() -> Option<String> {
        let fmt = register_format("HTML Format")?;
        let mut bytes = read_global_bytes(fmt, MAX_CLIPBOARD_HTML_BYTES)?;
        if let Some(nul) = bytes.iter().position(|&b| b == 0) {
            bytes.truncate(nul);
        }
        if bytes.is_empty() {
            return None;
        }
        Some(String::from_utf8_lossy(&bytes).into_owned())
    }

    pub(super) fn read_platform_clipboard_media() -> PlatformReadOutcome {
        let Some(_guard) = ClipboardGuard::open() else {
            return PlatformReadOutcome::default();
        };

        // 1. CF_HDROP file list (Explorer, WeChat PC, QQ PC, Snipaste file copy)
        let hdrop_paths = read_cf_hdrop_paths();
        if !hdrop_paths.is_empty() {
            let (media, saw_existing) = resolve_candidate_image_paths(&hdrop_paths);
            if !media.is_none() {
                return PlatformReadOutcome {
                    media,
                    saw_file_selection: true,
                };
            }
            if saw_existing {
                return PlatformReadOutcome {
                    media: ClipboardMedia::None,
                    saw_file_selection: true,
                };
            }
        }

        // 2. Registered native image formats (PNG / JPEG / WebP / GIF)
        let raw_media = read_registered_image_bytes();
        if !raw_media.is_none() {
            return PlatformReadOutcome {
                media: raw_media,
                saw_file_selection: false,
            };
        }

        // 3. Windows "HTML Format" (`<img src="file:///...">` & `data:image/*`)
        if let Some(html) = read_cf_html() {
            let html_media = resolve_html_clipboard_media(&html);
            if !html_media.is_none() {
                return PlatformReadOutcome {
                    media: html_media,
                    saw_file_selection: false,
                };
            }
        }

        PlatformReadOutcome::default()
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use super::{
        resolve_candidate_image_paths, resolve_html_clipboard_media, ClipboardMedia,
        PlatformReadOutcome,
    };

    pub(super) fn read_platform_clipboard_media() -> PlatformReadOutcome {
        let Ok(mut clipboard) = arboard::Clipboard::new() else {
            return PlatformReadOutcome::default();
        };

        // 1. `text/uri-list` file selection on X11 / Wayland.
        let files = clipboard.get().file_list().unwrap_or_default();
        if !files.is_empty() {
            let (media, saw_existing) = resolve_candidate_image_paths(&files);
            if !media.is_none() {
                return PlatformReadOutcome {
                    media,
                    saw_file_selection: true,
                };
            }
            if saw_existing {
                return PlatformReadOutcome {
                    media: ClipboardMedia::None,
                    saw_file_selection: true,
                };
            }
        }

        // 2. HTML `<img>` references (`file:///` local paths & `data:image/*`).
        if let Ok(html) = clipboard.get().html() {
            let html_media = resolve_html_clipboard_media(&html);
            if !html_media.is_none() {
                return PlatformReadOutcome {
                    media: html_media,
                    saw_file_selection: false,
                };
            }
        }

        PlatformReadOutcome::default()
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
mod other {
    use super::PlatformReadOutcome;

    pub(super) fn read_platform_clipboard_media() -> PlatformReadOutcome {
        PlatformReadOutcome::default()
    }
}

fn read_platform_clipboard_media() -> PlatformReadOutcome {
    #[cfg(target_os = "macos")]
    {
        macos::read_platform_clipboard_media()
    }
    #[cfg(target_os = "windows")]
    {
        windows::read_platform_clipboard_media()
    }
    #[cfg(target_os = "linux")]
    {
        linux::read_platform_clipboard_media()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        other::read_platform_clipboard_media()
    }
}

fn read_clipboard_media_blocking(app: &tauri::AppHandle) -> ClipboardMedia {
    let outcome = read_platform_clipboard_media();
    if !outcome.media.is_none() || outcome.saw_file_selection {
        return outcome.media;
    }

    // Fallback: `tauri-plugin-clipboard-manager` (`arboard` DIB/TIFF/PNG RGBA).
    if let Ok(image) = app.clipboard().read_image() {
        if let Some(png_bytes) = encode_rgba_to_png(image.rgba(), image.width(), image.height()) {
            return ClipboardMedia::Image {
                mime: "image/png".to_string(),
                filename: timestamped_clipboard_filename("png", 0),
                data_base64: base64::engine::general_purpose::STANDARD.encode(&png_bytes),
            };
        }
    }

    ClipboardMedia::None
}

/// Read images or local image file references from the OS clipboard across
/// macOS, Windows, and Linux.
#[tauri::command]
pub async fn read_clipboard_media(app: tauri::AppHandle) -> AppResult<ClipboardMedia> {
    let media = tauri::async_runtime::spawn_blocking(move || read_clipboard_media_blocking(&app))
        .await
        .unwrap_or(ClipboardMedia::None);
    Ok(media)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    fn sample_png_bytes() -> Vec<u8> {
        // Real 2x2 RGBA PNG encoded via PngEncoder so both magic-byte and image
        // decoding checks exercise authentic image data.
        let rgba = [
            255u8, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
        ];
        encode_rgba_to_png(&rgba, 2, 2).expect("valid 2x2 PNG")
    }

    fn sample_tiff_bytes() -> Vec<u8> {
        let img = image::RgbaImage::from_raw(
            2,
            2,
            vec![
                255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255,
            ],
        )
        .expect("valid 2x2 RGBA image");
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, ImageFormat::Tiff)
            .expect("encode 2x2 TIFF");
        out.into_inner()
    }

    fn sample_jpeg_bytes() -> Vec<u8> {
        vec![0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, b'J', b'F', b'I', b'F']
    }

    fn sample_webp_bytes() -> Vec<u8> {
        vec![
            b'R', b'I', b'F', b'F', 0x1a, 0x00, 0x00, 0x00, b'W', b'E', b'B', b'P', b'V', b'P',
            b'8', b' ',
        ]
    }

    fn sample_gif_bytes() -> Vec<u8> {
        b"GIF89a\x01\x00\x01\x00\x00\x00\x00;".to_vec()
    }

    #[test]
    fn serializes_clipboard_media_with_camel_case_wire_contract() {
        let files = serde_json::to_value(ClipboardMedia::Files {
            paths: vec!["/a/shot.png".to_string()],
        })
        .unwrap();
        assert_eq!(
            files,
            serde_json::json!({ "kind": "files", "paths": ["/a/shot.png"] })
        );

        let image = serde_json::to_value(ClipboardMedia::Image {
            mime: "image/png".to_string(),
            filename: "clip.png".to_string(),
            data_base64: "AAAA".to_string(),
        })
        .unwrap();
        assert_eq!(
            image,
            serde_json::json!({
                "kind": "image",
                "mime": "image/png",
                "filename": "clip.png",
                "dataBase64": "AAAA",
            })
        );

        let none = serde_json::to_value(ClipboardMedia::None).unwrap();
        assert_eq!(none, serde_json::json!({ "kind": "none" }));
    }

    #[test]
    fn sniffs_supported_image_magic_bytes_and_rejects_text() {
        assert_eq!(
            sniff_image_kind(&sample_png_bytes()),
            Some(SniffedImageKind::Png)
        );
        assert_eq!(
            sniff_image_kind(&sample_jpeg_bytes()),
            Some(SniffedImageKind::Jpeg)
        );
        assert_eq!(
            sniff_image_kind(&sample_webp_bytes()),
            Some(SniffedImageKind::Webp)
        );
        assert_eq!(
            sniff_image_kind(&sample_gif_bytes()),
            Some(SniffedImageKind::Gif)
        );
        assert_eq!(sniff_image_kind(b"BM\x00\x00"), Some(SniffedImageKind::Bmp));
        assert_eq!(
            sniff_image_kind(&sample_tiff_bytes()),
            Some(SniffedImageKind::Tiff)
        );
        // Minimal ISO BMFF HEIC header (`ftypheic`).
        assert_eq!(
            sniff_image_kind(b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic"),
            Some(SniffedImageKind::Heic)
        );
        assert_eq!(sniff_image_kind(b"plain text secret"), None);
        assert_eq!(
            sniff_image_kind(b"<svg xmlns='http://www.w3.org/2000/svg'/>"),
            None
        );
    }

    #[test]
    fn strips_windows_verbatim_path_prefixes() {
        assert_eq!(
            normalize_display_path_str(r"\\?\C:\Pictures\shot.png"),
            r"C:\Pictures\shot.png"
        );
        assert_eq!(
            normalize_display_path_str(r"\\?\UNC\fileserver\share\shot.png"),
            r"\\fileserver\share\shot.png"
        );
        assert_eq!(normalize_display_path_str("/tmp/shot.png"), "/tmp/shot.png");
    }

    #[test]
    fn validates_extensions_magic_bytes_directories_and_size_limit() {
        let dir = tempfile::tempdir().unwrap();
        let ok_png = dir.path().join("shot.png");
        let ok_jpg = dir.path().join("photo.JPG");
        let fake_png = dir.path().join("secret-disguised.png");
        let txt_file = dir.path().join("notes.txt");
        let empty_png = dir.path().join("empty.png");
        let oversized_png = dir.path().join("huge.png");
        let sub_dir = dir.path().join("folder.png");

        fs::write(&ok_png, sample_png_bytes()).unwrap();
        fs::write(&ok_jpg, sample_jpeg_bytes()).unwrap();
        fs::write(&fake_png, b"API_KEY=not-an-image").unwrap();
        fs::write(&txt_file, b"hello").unwrap();
        fs::write(&empty_png, b"").unwrap();
        fs::create_dir(&sub_dir).unwrap();

        // Sparse-friendly > 25 MiB file with valid PNG signature.
        {
            let f = fs::File::create(&oversized_png).unwrap();
            f.set_len(MAX_CLIPBOARD_IMAGE_BYTES + 1).unwrap();
            use std::io::Write;
            let mut f = fs::OpenOptions::new()
                .write(true)
                .open(&oversized_png)
                .unwrap();
            f.write_all(&sample_png_bytes()).unwrap();
        }

        let (media, saw_existing) = resolve_candidate_image_paths(&[
            ok_png.clone(),
            ok_png.clone(), // duplicate should be deduplicated
            ok_jpg.clone(),
            fake_png,
            txt_file.clone(),
            empty_png,
            oversized_png,
            sub_dir,
            dir.path().join("missing.png"),
        ]);

        assert!(saw_existing);
        assert_eq!(
            media,
            ClipboardMedia::Files {
                paths: vec![
                    normalize_display_path(&ok_png.canonicalize().unwrap()),
                    normalize_display_path(&ok_jpg.canonicalize().unwrap()),
                ]
            }
        );

        // Non-image file alone returns None while still marking `saw_existing = true`
        // so macOS never falls back to Finder's document icon TIFF.
        let (non_img_media, non_img_seen) = resolve_candidate_image_paths(&[txt_file]);
        assert_eq!(non_img_media, ClipboardMedia::None);
        assert!(non_img_seen);
    }

    #[test]
    fn converts_tiff_files_to_png_and_bundles_mixed_selections() {
        let dir = tempfile::tempdir().unwrap();
        let tiff_path = dir.path().join("capture.tiff");
        let png_path = dir.path().join("keep-raw.png");
        fs::write(&tiff_path, sample_tiff_bytes()).unwrap();
        fs::write(&png_path, sample_png_bytes()).unwrap();

        // Single TIFF file converts cleanly to a single PNG Image payload.
        let (single, _) = resolve_candidate_image_paths(std::slice::from_ref(&tiff_path));
        match single {
            ClipboardMedia::Image {
                mime,
                filename,
                data_base64,
            } => {
                assert_eq!(mime, "image/png");
                assert_eq!(filename, "capture.png");
                let decoded = base64::engine::general_purpose::STANDARD
                    .decode(data_base64)
                    .unwrap();
                assert_eq!(sniff_image_kind(&decoded), Some(SniffedImageKind::Png));
            }
            other => panic!("expected converted PNG image, got {other:?}"),
        }

        // Mixed PNG + TIFF selection returns a Bundle with untouched PNG path + converted PNG bytes.
        let (mixed, _) = resolve_candidate_image_paths(&[png_path.clone(), tiff_path]);
        match mixed {
            ClipboardMedia::Bundle { paths, images } => {
                assert_eq!(
                    paths,
                    vec![normalize_display_path(&png_path.canonicalize().unwrap())]
                );
                assert_eq!(images.len(), 1);
                assert_eq!(images[0].mime, "image/png");
                assert_eq!(images[0].filename, "capture.png");
            }
            other => panic!("expected Bundle, got {other:?}"),
        }
    }

    #[test]
    fn preserves_native_png_jpeg_webp_gif_raw_bytes_without_reencoding() {
        let cases = [
            (sample_png_bytes(), "image/png"),
            (sample_jpeg_bytes(), "image/jpeg"),
            (sample_webp_bytes(), "image/webp"),
            (sample_gif_bytes(), "image/gif"),
        ];
        for (raw, expected_mime) in cases {
            let payload = payload_from_raw_image_bytes(&raw, 0).expect("valid payload");
            assert_eq!(payload.mime, expected_mime);
            let roundtrip = base64::engine::general_purpose::STANDARD
                .decode(&payload.data_base64)
                .unwrap();
            assert_eq!(roundtrip, raw);
        }
    }

    #[test]
    fn extracts_html_file_url_images_and_blocks_non_image_or_remote_urls() {
        let dir = tempfile::tempdir().unwrap();
        let img_path = dir.path().join("wechat 截图 & 1.png");
        let secret_path = dir.path().join("secret.txt");
        let disguised_path = dir.path().join("disguised.jpg");
        fs::write(&img_path, sample_png_bytes()).unwrap();
        fs::write(&secret_path, b"do not read").unwrap();
        fs::write(&disguised_path, b"not jpeg bytes").unwrap();

        let img_url = url::Url::from_file_path(&img_path).unwrap();
        let secret_url = url::Url::from_file_path(&secret_path).unwrap();
        let disguised_url = url::Url::from_file_path(&disguised_path).unwrap();

        // Simulate Windows CF_HTML header + WeChat/Feishu HTML snippet with HTML-encoded `&amp;`.
        let html = format!(
            "Version:0.9\r\nStartHTML:00000097\r\n<html><body><!--StartFragment-->\
             <img src=\"{}\">\
             <img src='{}'>\
             <img src=\"{}\">\
             <img src=\"file://evil.example/share/a.png\">\
             <img src=\"https://example.com/remote.png\">\
             <!--EndFragment--></body></html>",
            img_url.as_str().replace('&', "&amp;"),
            secret_url.as_str(),
            disguised_url.as_str(),
        );

        let media = resolve_html_clipboard_media(&html);
        assert_eq!(
            media,
            ClipboardMedia::Files {
                paths: vec![normalize_display_path(&img_path.canonicalize().unwrap())]
            }
        );
    }

    #[test]
    fn extracts_html_data_url_images_and_rejects_svg_or_non_image_data() {
        let png_b64 = base64::engine::general_purpose::STANDARD.encode(sample_png_bytes());
        let svg_b64 = base64::engine::general_purpose::STANDARD.encode(b"<svg/>");
        let txt_b64 = base64::engine::general_purpose::STANDARD.encode(b"hello");
        let html = format!(
            "<img src=\"data:image/svg+xml;base64,{svg_b64}\">\
             <img src=\"data:text/plain;base64,{txt_b64}\">\
             <img src=\"data:image/png;base64,{png_b64}\">"
        );

        let media = resolve_html_clipboard_media(&html);
        match media {
            ClipboardMedia::Image {
                mime, data_base64, ..
            } => {
                assert_eq!(mime, "image/png");
                assert_eq!(data_base64, png_b64);
            }
            other => panic!("expected single PNG image, got {other:?}"),
        }
    }

    #[test]
    fn parses_linux_uri_list_with_comments_and_percent_encoding() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("screen shot.png");
        fs::write(&file, sample_png_bytes()).unwrap();
        let url = url::Url::from_file_path(&file).unwrap();

        let uri_list = format!("# comment\r\n{}\r\n\r\nhttps://example.com/a.png\r\n", url);
        let parsed = parse_uri_list(&uri_list);
        assert_eq!(parsed, vec![file]);
    }

    #[test]
    fn heic_conversion_never_falls_back_to_unbounded_decoder_on_oversized_or_malformed_heic() {
        // Malformed HEIC bytes must return None without panicking or leaking.
        let malformed = b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heicCORRUPT";
        assert_eq!(
            convert_bytes_to_png(malformed, SniffedImageKind::Heic),
            None
        );

        // Oversized (> 25 MiB, still < MAX_RAW_CONVERTIBLE_BYTES = 96 MiB) HEIC payload
        // must be rejected by the bounded transcoder and NEVER fall back to NSImage.
        let mut oversized = vec![0u8; MAX_CLIPBOARD_IMAGE_BYTES as usize + 1];
        let header = b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic";
        oversized[..header.len()].copy_from_slice(header);
        assert_eq!(
            convert_bytes_to_png(&oversized, SniffedImageKind::Heic),
            None
        );

        #[cfg(target_os = "macos")]
        {
            // Real valid macOS HEIC padded past 25 MiB: NSImage would still decode it if
            // fallback were reached, so returning None proves the OOM guard cannot be bypassed.
            let dir = tempfile::tempdir().unwrap();
            let png_path = dir.path().join("seed.png");
            let heic_path = dir.path().join("seed.heic");
            fs::write(&png_path, sample_png_bytes()).unwrap();
            let status = std::process::Command::new("/usr/bin/sips")
                .args([
                    "-s",
                    "format",
                    "heic",
                    &png_path.to_string_lossy(),
                    "--out",
                    &heic_path.to_string_lossy(),
                ])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .expect("run /usr/bin/sips");
            assert!(status.success() && heic_path.exists());
            let mut padded_heic = fs::read(&heic_path).unwrap();
            padded_heic.resize(MAX_CLIPBOARD_IMAGE_BYTES as usize + 1, 0);
            assert_eq!(
                convert_bytes_to_png(&padded_heic, SniffedImageKind::Heic),
                None
            );
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_isolated_pasteboard_reads_png_tiff_file_urls_html_and_skips_finder_doc_icons() {
        use objc2::runtime::ProtocolObject;
        use objc2_app_kit::{
            NSPasteboard, NSPasteboardTypeHTML, NSPasteboardTypePNG, NSPasteboardTypeTIFF,
        };
        use objc2_foundation::{ns_string, NSArray, NSData, NSString, NSURL};

        let pasteboard = NSPasteboard::pasteboardWithUniqueName();
        struct PasteboardDrop(objc2::rc::Retained<NSPasteboard>);
        impl Drop for PasteboardDrop {
            fn drop(&mut self) {
                let _: () = unsafe { objc2::msg_send![&*self.0, releaseGlobally] };
            }
        }
        let pb = PasteboardDrop(pasteboard);

        // 1. Raw PNG bytes on NSPasteboard (lossless passthrough).
        let raw_png = sample_png_bytes();
        pb.0.clearContents();
        let png_data = NSData::with_bytes(&raw_png);
        assert!(pb
            .0
            .setData_forType(Some(&png_data), unsafe { NSPasteboardTypePNG }));
        let png_outcome = macos::read_from_pasteboard(&pb.0);
        match png_outcome.media {
            ClipboardMedia::Image {
                mime, data_base64, ..
            } => {
                assert_eq!(mime, "image/png");
                assert_eq!(
                    base64::engine::general_purpose::STANDARD
                        .decode(data_base64)
                        .unwrap(),
                    raw_png
                );
            }
            other => panic!("expected raw PNG image, got {other:?}"),
        }

        // 2. Raw TIFF screenshot on NSPasteboard -> converted to valid PNG.
        let raw_tiff = sample_tiff_bytes();
        pb.0.clearContents();
        let tiff_data = NSData::with_bytes(&raw_tiff);
        assert!(pb
            .0
            .setData_forType(Some(&tiff_data), unsafe { NSPasteboardTypeTIFF }));
        let tiff_outcome = macos::read_from_pasteboard(&pb.0);
        match tiff_outcome.media {
            ClipboardMedia::Image {
                mime, data_base64, ..
            } => {
                assert_eq!(mime, "image/png");
                let decoded = base64::engine::general_purpose::STANDARD
                    .decode(data_base64)
                    .unwrap();
                assert_eq!(sniff_image_kind(&decoded), Some(SniffedImageKind::Png));
            }
            other => panic!("expected converted PNG from TIFF, got {other:?}"),
        }

        // 3. Finder `public.file-url` for local image file (also with plain-text filename alongside).
        let dir = tempfile::tempdir().unwrap();
        let shot_path = dir.path().join("Finder Shot.png");
        fs::write(&shot_path, &raw_png).unwrap();
        pb.0.clearContents();
        let file_url = NSURL::fileURLWithPath(&NSString::from_str(&shot_path.to_string_lossy()));
        let objects = NSArray::from_retained_slice(&[ProtocolObject::from_retained(file_url)]);
        assert!(pb.0.writeObjects(&objects));
        assert!(pb
            .0
            .setString_forType(ns_string!("Finder Shot.png"), unsafe {
                objc2_app_kit::NSPasteboardTypeString
            }));
        let file_outcome = macos::read_from_pasteboard(&pb.0);
        assert_eq!(
            file_outcome.media,
            ClipboardMedia::Files {
                paths: vec![normalize_display_path(&shot_path.canonicalize().unwrap())]
            }
        );

        // 4. Finder copying a non-image file (.txt) ALSO places a `public.tiff` file icon
        //    on the pasteboard — verify we DO NOT misread the icon as a pasted image!
        let txt_path = dir.path().join("notes.txt");
        fs::write(&txt_path, b"just notes").unwrap();
        pb.0.clearContents();
        let txt_url = NSURL::fileURLWithPath(&NSString::from_str(&txt_path.to_string_lossy()));
        let txt_objects = NSArray::from_retained_slice(&[ProtocolObject::from_retained(txt_url)]);
        assert!(pb.0.writeObjects(&txt_objects));
        let _ =
            pb.0.setData_forType(Some(&tiff_data), unsafe { NSPasteboardTypeTIFF });
        let txt_outcome = macos::read_from_pasteboard(&pb.0);
        assert_eq!(txt_outcome.media, ClipboardMedia::None);
        assert!(txt_outcome.saw_file_selection);

        // 5. HTML `<img src="file:///...">` on `public.html` (WeChat/Feishu pattern).
        pb.0.clearContents();
        let html_url = url::Url::from_file_path(&shot_path).unwrap();
        let html_str = format!("<html><body><img src=\"{html_url}\"></body></html>");
        assert!(pb
            .0
            .setString_forType(&NSString::from_str(&html_str), unsafe {
                NSPasteboardTypeHTML
            }));
        let html_outcome = macos::read_from_pasteboard(&pb.0);
        assert_eq!(
            html_outcome.media,
            ClipboardMedia::Files {
                paths: vec![normalize_display_path(&shot_path.canonicalize().unwrap())]
            }
        );

        // 6. Legacy NSFilenamesPboardType (plist array of POSIX paths).
        pb.0.clearContents();
        let plist_paths =
            NSArray::from_retained_slice(&[NSString::from_str(&shot_path.to_string_lossy())]);
        assert!(unsafe {
            pb.0.setPropertyList_forType(&plist_paths, ns_string!("NSFilenamesPboardType"))
        });
        let legacy_outcome = macos::read_from_pasteboard(&pb.0);
        assert_eq!(
            legacy_outcome.media,
            ClipboardMedia::Files {
                paths: vec![normalize_display_path(&shot_path.canonicalize().unwrap())]
            }
        );

        // 7. Real macOS HEIC conversion (when `/usr/bin/sips` can generate a fixture).
        let heic_path = dir.path().join("iphone_photo.heic");
        if let Ok(status) = std::process::Command::new("/usr/bin/sips")
            .args([
                "-s",
                "format",
                "heic",
                &shot_path.to_string_lossy(),
                "--out",
                &heic_path.to_string_lossy(),
            ])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
        {
            if status.success() && heic_path.exists() {
                // 7a. HEIC file URL -> converted to PNG Image payload.
                pb.0.clearContents();
                let heic_url =
                    NSURL::fileURLWithPath(&NSString::from_str(&heic_path.to_string_lossy()));
                let heic_objects =
                    NSArray::from_retained_slice(&[ProtocolObject::from_retained(heic_url)]);
                assert!(pb.0.writeObjects(&heic_objects));
                let heic_file_outcome = macos::read_from_pasteboard(&pb.0);
                match heic_file_outcome.media {
                    ClipboardMedia::Image {
                        mime,
                        filename,
                        data_base64,
                    } => {
                        assert_eq!(mime, "image/png");
                        assert_eq!(filename, "iphone_photo.png");
                        let decoded = base64::engine::general_purpose::STANDARD
                            .decode(data_base64)
                            .unwrap();
                        assert_eq!(sniff_image_kind(&decoded), Some(SniffedImageKind::Png));
                    }
                    other => panic!("expected HEIC file converted to PNG, got {other:?}"),
                }

                // 7b. Raw `public.heic` pasteboard data -> converted to PNG Image payload.
                let heic_bytes = fs::read(&heic_path).unwrap();
                pb.0.clearContents();
                let heic_data = NSData::with_bytes(&heic_bytes);
                assert!(pb
                    .0
                    .setData_forType(Some(&heic_data), ns_string!("public.heic")));
                let heic_raw_outcome = macos::read_from_pasteboard(&pb.0);
                match heic_raw_outcome.media {
                    ClipboardMedia::Image {
                        mime, data_base64, ..
                    } => {
                        assert_eq!(mime, "image/png");
                        let decoded = base64::engine::general_purpose::STANDARD
                            .decode(data_base64)
                            .unwrap();
                        assert_eq!(sniff_image_kind(&decoded), Some(SniffedImageKind::Png));
                    }
                    other => panic!("expected raw public.heic converted to PNG, got {other:?}"),
                }
            }
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "touches system generalPasteboard (with backup & restore); run explicitly for real-device verification"]
    fn macos_general_pasteboard_live_roundtrip() {
        use objc2::runtime::ProtocolObject;
        use objc2::AnyThread;
        use objc2_app_kit::{
            NSPasteboard, NSPasteboardItem, NSPasteboardTypePNG, NSPasteboardTypeString,
            NSPasteboardTypeTIFF,
        };
        use objc2_foundation::{ns_string, NSArray, NSData, NSString, NSURL};

        let pb = NSPasteboard::generalPasteboard();

        // Snapshot all existing items & representations so we restore the user's
        // clipboard cleanly even if an assertion panics.
        let backup: Vec<Vec<(String, Vec<u8>)>> = pb
            .pasteboardItems()
            .map(|items| {
                items
                    .iter()
                    .map(|item| {
                        item.types()
                            .iter()
                            .filter_map(|ty| {
                                let data = item.dataForType(&ty)?;
                                Some((ty.to_string(), data.to_vec()))
                            })
                            .collect()
                    })
                    .collect()
            })
            .unwrap_or_default();

        struct RestoreGuard {
            pb: objc2::rc::Retained<NSPasteboard>,
            backup: Vec<Vec<(String, Vec<u8>)>>,
        }
        impl Drop for RestoreGuard {
            fn drop(&mut self) {
                self.pb.clearContents();
                if self.backup.is_empty() {
                    return;
                }
                let restored_items: Vec<_> = self
                    .backup
                    .iter()
                    .map(|entries| {
                        let item = NSPasteboardItem::init(NSPasteboardItem::alloc());
                        for (ty, bytes) in entries {
                            let _ = item.setData_forType(
                                &NSData::with_bytes(bytes),
                                &NSString::from_str(ty),
                            );
                        }
                        ProtocolObject::from_retained(item)
                    })
                    .collect();
                let array = NSArray::from_retained_slice(&restored_items);
                let _ = self.pb.writeObjects(&array);
            }
        }
        let _restore = RestoreGuard {
            pb: pb.clone(),
            backup,
        };

        // 1. Live generalPasteboard PNG bitmap
        let raw_png = sample_png_bytes();
        pb.clearContents();
        assert!(
            pb.setData_forType(Some(&NSData::with_bytes(&raw_png)), unsafe {
                NSPasteboardTypePNG
            })
        );
        let png_res = read_platform_clipboard_media();
        match png_res.media {
            ClipboardMedia::Image {
                mime, data_base64, ..
            } => {
                assert_eq!(mime, "image/png");
                assert_eq!(
                    base64::engine::general_purpose::STANDARD
                        .decode(data_base64)
                        .unwrap(),
                    raw_png
                );
            }
            other => panic!("live generalPasteboard PNG failed: {other:?}"),
        }

        // 2. Live generalPasteboard TIFF screenshot -> converted to PNG
        let raw_tiff = sample_tiff_bytes();
        pb.clearContents();
        assert!(
            pb.setData_forType(Some(&NSData::with_bytes(&raw_tiff)), unsafe {
                NSPasteboardTypeTIFF
            })
        );
        let tiff_res = read_platform_clipboard_media();
        match tiff_res.media {
            ClipboardMedia::Image {
                mime, data_base64, ..
            } => {
                assert_eq!(mime, "image/png");
                let decoded = base64::engine::general_purpose::STANDARD
                    .decode(data_base64)
                    .unwrap();
                assert_eq!(sniff_image_kind(&decoded), Some(SniffedImageKind::Png));
            }
            other => panic!("live generalPasteboard TIFF failed: {other:?}"),
        }

        // 3. Live generalPasteboard Finder `public.file-url` + plain-text filename
        let dir = tempfile::tempdir().unwrap();
        let shot = dir.path().join("live_finder_shot.png");
        fs::write(&shot, &raw_png).unwrap();
        pb.clearContents();
        let file_url = NSURL::fileURLWithPath(&NSString::from_str(&shot.to_string_lossy()));
        let objects = NSArray::from_retained_slice(&[ProtocolObject::from_retained(file_url)]);
        assert!(pb.writeObjects(&objects));
        assert!(
            pb.setString_forType(ns_string!("live_finder_shot.png"), unsafe {
                NSPasteboardTypeString
            })
        );
        let file_res = read_platform_clipboard_media();
        assert_eq!(
            file_res.media,
            ClipboardMedia::Files {
                paths: vec![normalize_display_path(&shot.canonicalize().unwrap())]
            }
        );
    }
}
