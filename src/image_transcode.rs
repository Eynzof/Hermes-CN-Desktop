//! Cross-platform HEIC / HEIF auto-transcoding for attachment preview and upload.
//!
//! Core's `image.attach_bytes` and non-Safari WebViews reject raw `.heic`/`.heif`
//! containers. This module sniffs HEIC/HEIF by extension or ISO-BMFF `ftyp`
//! brand and converts it to a web- and model-ready format:
//! - macOS: native `ImageIO` (`CGImageSource` + `CGImageDestination`), baking
//!   EXIF orientation into the pixel buffer; opaque images encode as JPEG
//!   (quality 0.90) and alpha images encode as PNG.
//! - Windows: native Windows Imaging Component (WIC) when the system has the
//!   HEIF Image Extensions codec installed; otherwise returns a clear Chinese
//!   user error rather than letting raw HEIC reach Core.
//! - Linux / other targets: returns the same clear Chinese user error.

use crate::error::{AppError, AppResult};

/// Maximum accepted raw HEIC input size (25 MiB, aligned with clipboard & Core).
pub(crate) const MAX_TRANSCODE_INPUT_BYTES: usize = 25 * 1024 * 1024;
/// Maximum accepted single image edge in pixels before refusing decode (OOM guard).
pub(crate) const MAX_TRANSCODE_DIMENSION: u32 = 16_384;
/// Maximum accepted total decoded pixel count (100 MP, OOM guard).
pub(crate) const MAX_TRANSCODE_PIXELS: u64 = 100_000_000;
/// Lossy JPEG compression quality for opaque HEIC/HEIF images.
#[cfg(any(target_os = "macos", target_os = "windows"))]
const JPEG_QUALITY: f64 = 0.90;

#[cfg(any(not(target_os = "macos"), test))]
pub(crate) const HEIC_UNSUPPORTED_ERROR: &str =
    "当前系统暂不支持直接解码 HEIC 图片，请先转为 JPG/PNG 后重试";
pub(crate) const HEIC_DECODE_FAILED_ERROR: &str =
    "无法解析该 HEIC 图片，请确认文件完整或先转为 JPG/PNG 后重试";
pub(crate) const HEIC_TOO_LARGE_ERROR: &str = "图片尺寸或体积过大，请先压缩或转为 JPG/PNG 后重试";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TranscodedImage {
    pub mime: &'static str,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TranscodeOutputPreference {
    /// Encode opaque images as JPEG (q=0.90) and images with alpha as PNG.
    AutoJpegOrPng,
    /// Always encode as PNG (used by clipboard paste compatibility path).
    ForcePng,
}

/// Returns true when the file extension indicates HEIC or HEIF.
pub(crate) fn is_heic_extension(ext: &str) -> bool {
    let trimmed = ext.trim().trim_start_matches('.');
    trimmed.eq_ignore_ascii_case("heic") || trimmed.eq_ignore_ascii_case("heif")
}

const MAX_FTYP_HEADER_SCAN_BYTES: usize = 256;
const MAX_FTYP_HEADER_SAMPLE_BOX_SIZE: usize = 1024;
const CLIPBOARD_HEADER_SAMPLE_BYTES: usize = 64;

fn is_heic_brand(brand: &[u8]) -> bool {
    matches!(
        brand,
        b"heic"
            | b"heix"
            | b"hevc"
            | b"hevx"
            | b"mif1"
            | b"msf1"
            | b"heim"
            | b"heis"
            | b"hevm"
            | b"hevs"
    )
}

fn parse_heic_ftyp(bytes: &[u8], require_complete_box: bool) -> bool {
    if bytes.len() < 16 || &bytes[4..8] != b"ftyp" {
        return false;
    }
    let box_size = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
    if box_size < 16 || box_size % 4 != 0 {
        return false;
    }
    if require_complete_box || bytes.len() != CLIPBOARD_HEADER_SAMPLE_BYTES {
        if box_size > bytes.len() {
            return false;
        }
    } else if box_size > MAX_FTYP_HEADER_SAMPLE_BOX_SIZE {
        return false;
    }
    let major = &bytes[8..12];
    let major_is_heic = is_heic_brand(major);
    if !major_is_heic && major != b"miaf" {
        return false;
    }
    let scan_end = box_size.min(bytes.len()).min(MAX_FTYP_HEADER_SCAN_BYTES);
    let mut has_heic_brand = major_is_heic;
    let mut offset = 16;
    while offset + 4 <= scan_end {
        let brand = &bytes[offset..offset + 4];
        if matches!(brand, b"avif" | b"avis") {
            return false;
        }
        if is_heic_brand(brand) {
            has_heic_brand = true;
        }
        offset += 4;
    }
    has_heic_brand
}

/// Sniff an ISO-BMFF `ftyp` header for HEIC / HEIF brands.
///
/// Validates the `ftyp` box size (>= 16, 4-byte aligned, bounded by input length
/// except for 64-byte header samples), whitelists HEIC/HEIF/MIAF major brands,
/// requires a HEIC/HEIF brand when major is `miaf`, and explicitly rejects AVIF
/// (`avif` / `avis`).
pub(crate) fn is_heic_isobmff(bytes: &[u8]) -> bool {
    parse_heic_ftyp(bytes, false)
}

fn is_valid_complete_heic_isobmff(bytes: &[u8]) -> bool {
    parse_heic_ftyp(bytes, true)
}

fn is_image_or_empty_extension(ext: &str) -> bool {
    let trimmed = ext.trim().trim_start_matches('.');
    if trimmed.is_empty() {
        return true;
    }
    matches!(
        trimmed.to_ascii_lowercase().as_str(),
        "apng"
            | "avif"
            | "bmp"
            | "gif"
            | "heic"
            | "heif"
            | "ico"
            | "jpeg"
            | "jpg"
            | "png"
            | "svg"
            | "tif"
            | "tiff"
            | "webp"
    )
}

/// Returns true when the payload should go through HEIC/HEIF transcoding.
///
/// Only sniffs ISO-BMFF magic bytes when the extension is empty or a known image
/// extension so non-image attachments (such as `.mp4` / `.mov`) are never routed
/// into image transcoding.
pub(crate) fn is_heic_candidate(bytes: &[u8], ext: &str) -> bool {
    if is_heic_extension(ext) {
        return true;
    }
    is_image_or_empty_extension(ext) && is_heic_isobmff(bytes)
}

#[cfg_attr(
    not(any(target_os = "macos", target_os = "windows", test)),
    allow(dead_code)
)]
pub(crate) fn validate_dimensions(width: u32, height: u32) -> AppResult<()> {
    if width == 0 || height == 0 {
        return Err(AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()));
    }
    let pixels = u64::from(width).saturating_mul(u64::from(height));
    if width > MAX_TRANSCODE_DIMENSION
        || height > MAX_TRANSCODE_DIMENSION
        || pixels > MAX_TRANSCODE_PIXELS
    {
        return Err(AppError::InvalidRequest(HEIC_TOO_LARGE_ERROR.into()));
    }
    Ok(())
}

/// Transcode a non-web image (HEIC / HEIF) into JPEG (opaque) or PNG (alpha)
/// for upload and preview. Returns `Ok(None)` when the input is not HEIC/HEIF.
pub(crate) fn transcode_non_web_image_for_upload(
    bytes: &[u8],
    ext: &str,
    max_output_bytes: usize,
) -> AppResult<Option<TranscodedImage>> {
    if !is_heic_candidate(bytes, ext) {
        return Ok(None);
    }
    transcode_heic_for_upload(bytes, max_output_bytes).map(Some)
}

/// Transcode raw HEIC / HEIF bytes into JPEG (opaque) or PNG (alpha).
pub(crate) fn transcode_heic_for_upload(
    bytes: &[u8],
    max_output_bytes: usize,
) -> AppResult<TranscodedImage> {
    transcode_heic_with_preference(
        bytes,
        TranscodeOutputPreference::AutoJpegOrPng,
        max_output_bytes,
    )
}

/// Transcode raw HEIC / HEIF bytes into PNG (used by clipboard paste path).
pub(crate) fn transcode_heic_to_png(bytes: &[u8], max_output_bytes: usize) -> Option<Vec<u8>> {
    transcode_heic_with_preference(bytes, TranscodeOutputPreference::ForcePng, max_output_bytes)
        .ok()
        .map(|img| img.bytes)
}

#[cfg(all(test, target_os = "windows"))]
pub(crate) fn transcode_via_platform_for_test(
    bytes: &[u8],
    max_output_bytes: usize,
) -> AppResult<TranscodedImage> {
    windows_wic::transcode_heic(
        bytes,
        TranscodeOutputPreference::AutoJpegOrPng,
        max_output_bytes,
    )
}

fn transcode_heic_with_preference(
    bytes: &[u8],
    preference: TranscodeOutputPreference,
    max_output_bytes: usize,
) -> AppResult<TranscodedImage> {
    transcode_heic_with_preference_and_decoder(
        bytes,
        preference,
        max_output_bytes,
        platform_transcode_heic,
    )
}

fn transcode_heic_with_preference_and_decoder<F>(
    bytes: &[u8],
    preference: TranscodeOutputPreference,
    max_output_bytes: usize,
    decode: F,
) -> AppResult<TranscodedImage>
where
    F: FnOnce(&[u8], TranscodeOutputPreference, usize) -> AppResult<TranscodedImage>,
{
    if bytes.is_empty() {
        return Err(AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()));
    }
    if bytes.len() > MAX_TRANSCODE_INPUT_BYTES {
        return Err(AppError::InvalidRequest(HEIC_TOO_LARGE_ERROR.into()));
    }
    // Reject spoofed/non-HEIC payloads before invoking platform codecs (Windows WIC
    // returns COMPONENTNOTFOUND / UNKNOWNIMAGEFORMAT for MP4 or random bytes, which
    // would otherwise be misclassified as missing HEIF system codec support).
    if !is_valid_complete_heic_isobmff(bytes) {
        return Err(AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()));
    }

    let transcoded = decode(bytes, preference, max_output_bytes)?;
    if transcoded.bytes.is_empty() {
        return Err(AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()));
    }
    if transcoded.bytes.len() > max_output_bytes {
        return Err(AppError::InvalidRequest(HEIC_TOO_LARGE_ERROR.into()));
    }
    Ok(transcoded)
}

fn platform_transcode_heic(
    bytes: &[u8],
    preference: TranscodeOutputPreference,
    max_output_bytes: usize,
) -> AppResult<TranscodedImage> {
    #[cfg(target_os = "macos")]
    {
        macos::transcode_heic(bytes, preference, max_output_bytes)
    }
    #[cfg(target_os = "windows")]
    {
        windows_wic::transcode_heic(bytes, preference, max_output_bytes)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (bytes, preference, max_output_bytes);
        Err(AppError::InvalidRequest(HEIC_UNSUPPORTED_ERROR.into()))
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::c_void;
    use std::ptr;

    use super::{
        validate_dimensions, TranscodeOutputPreference, TranscodedImage, HEIC_DECODE_FAILED_ERROR,
        HEIC_TOO_LARGE_ERROR, JPEG_QUALITY,
    };
    use crate::error::{AppError, AppResult};

    type CFIndex = isize;
    type CFTypeID = usize;
    type CFTypeRef = *const c_void;
    type CFAllocatorRef = *const c_void;
    type CFDataRef = *const c_void;
    type CFMutableDataRef = *mut c_void;
    type CFDictionaryRef = *const c_void;
    type CFNumberRef = *const c_void;
    type CFStringRef = *const c_void;
    type CFBooleanRef = *const c_void;
    type CGImageSourceRef = *mut c_void;
    type CGImageDestinationRef = *mut c_void;
    type CGImageRef = *mut c_void;

    const K_CF_NUMBER_SINT64_TYPE: CFIndex = 4;
    const K_CF_NUMBER_FLOAT64_TYPE: CFIndex = 6;
    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        static kCFBooleanTrue: CFBooleanRef;
        static kCFTypeDictionaryKeyCallBacks: c_void;
        static kCFTypeDictionaryValueCallBacks: c_void;

        fn CFRelease(cf: CFTypeRef);
        fn CFGetTypeID(cf: CFTypeRef) -> CFTypeID;
        fn CFNumberGetTypeID() -> CFTypeID;
        fn CFBooleanGetTypeID() -> CFTypeID;
        fn CFDataCreate(allocator: CFAllocatorRef, bytes: *const u8, length: CFIndex) -> CFDataRef;
        fn CFDataCreateMutable(allocator: CFAllocatorRef, capacity: CFIndex) -> CFMutableDataRef;
        fn CFDataGetLength(the_data: CFDataRef) -> CFIndex;
        fn CFDataGetBytePtr(the_data: CFDataRef) -> *const u8;
        fn CFDictionaryCreate(
            allocator: CFAllocatorRef,
            keys: *const *const c_void,
            values: *const *const c_void,
            num_values: CFIndex,
            key_callbacks: *const c_void,
            value_callbacks: *const c_void,
        ) -> CFDictionaryRef;
        fn CFDictionaryGetValue(the_dict: CFDictionaryRef, key: *const c_void) -> *const c_void;
        fn CFNumberCreate(
            allocator: CFAllocatorRef,
            the_type: CFIndex,
            value_ptr: *const c_void,
        ) -> CFNumberRef;
        fn CFNumberGetValue(number: CFNumberRef, the_type: CFIndex, value_ptr: *mut c_void) -> u8;
        fn CFBooleanGetValue(boolean: CFBooleanRef) -> u8;
        fn CFStringCreateWithBytes(
            alloc: CFAllocatorRef,
            bytes: *const u8,
            num_bytes: CFIndex,
            encoding: u32,
            is_external_representation: u8,
        ) -> CFStringRef;
    }

    #[link(name = "ImageIO", kind = "framework")]
    extern "C" {
        static kCGImagePropertyPixelWidth: CFStringRef;
        static kCGImagePropertyPixelHeight: CFStringRef;
        static kCGImagePropertyHasAlpha: CFStringRef;
        static kCGImageSourceCreateThumbnailFromImageAlways: CFStringRef;
        static kCGImageSourceCreateThumbnailWithTransform: CFStringRef;
        static kCGImageSourceThumbnailMaxPixelSize: CFStringRef;
        static kCGImageSourceShouldCacheImmediately: CFStringRef;
        static kCGImageDestinationLossyCompressionQuality: CFStringRef;

        fn CGImageSourceCreateWithData(
            data: CFDataRef,
            options: CFDictionaryRef,
        ) -> CGImageSourceRef;
        fn CGImageSourceGetCount(isrc: CGImageSourceRef) -> usize;
        fn CGImageSourceCopyPropertiesAtIndex(
            isrc: CGImageSourceRef,
            index: usize,
            options: CFDictionaryRef,
        ) -> CFDictionaryRef;
        fn CGImageSourceCreateThumbnailAtIndex(
            isrc: CGImageSourceRef,
            index: usize,
            options: CFDictionaryRef,
        ) -> CGImageRef;
        fn CGImageDestinationCreateWithData(
            data: CFMutableDataRef,
            type_uti: CFStringRef,
            count: usize,
            options: CFDictionaryRef,
        ) -> CGImageDestinationRef;
        fn CGImageDestinationAddImage(
            idst: CGImageDestinationRef,
            image: CGImageRef,
            properties: CFDictionaryRef,
        );
        fn CGImageDestinationFinalize(idst: CGImageDestinationRef) -> u8;
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGImageGetWidth(image: CGImageRef) -> usize;
        fn CGImageGetHeight(image: CGImageRef) -> usize;
        fn CGImageRelease(image: CGImageRef);
    }

    struct CfOwned(CFTypeRef);

    impl CfOwned {
        fn new(ptr: CFTypeRef) -> Option<Self> {
            (!ptr.is_null()).then_some(Self(ptr))
        }

        fn as_ptr(&self) -> CFTypeRef {
            self.0
        }
    }

    impl Drop for CfOwned {
        fn drop(&mut self) {
            unsafe { CFRelease(self.0) };
        }
    }

    struct CgImageOwned(CGImageRef);

    impl CgImageOwned {
        fn new(ptr: CGImageRef) -> Option<Self> {
            (!ptr.is_null()).then_some(Self(ptr))
        }

        fn as_ptr(&self) -> CGImageRef {
            self.0
        }
    }

    impl Drop for CgImageOwned {
        fn drop(&mut self) {
            unsafe { CGImageRelease(self.0) };
        }
    }

    fn cf_string(s: &str) -> Option<CfOwned> {
        let ptr = unsafe {
            CFStringCreateWithBytes(
                ptr::null(),
                s.as_ptr(),
                s.len() as CFIndex,
                K_CF_STRING_ENCODING_UTF8,
                0,
            )
        };
        CfOwned::new(ptr)
    }

    fn cf_number_i64(value: i64) -> Option<CfOwned> {
        let ptr = unsafe {
            CFNumberCreate(
                ptr::null(),
                K_CF_NUMBER_SINT64_TYPE,
                (&value as *const i64).cast::<c_void>(),
            )
        };
        CfOwned::new(ptr)
    }

    fn cf_number_f64(value: f64) -> Option<CfOwned> {
        let ptr = unsafe {
            CFNumberCreate(
                ptr::null(),
                K_CF_NUMBER_FLOAT64_TYPE,
                (&value as *const f64).cast::<c_void>(),
            )
        };
        CfOwned::new(ptr)
    }

    fn cf_dictionary(keys: &[*const c_void], values: &[*const c_void]) -> Option<CfOwned> {
        debug_assert_eq!(keys.len(), values.len());
        let ptr = unsafe {
            CFDictionaryCreate(
                ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                keys.len() as CFIndex,
                ptr::addr_of!(kCFTypeDictionaryKeyCallBacks),
                ptr::addr_of!(kCFTypeDictionaryValueCallBacks),
            )
        };
        CfOwned::new(ptr)
    }

    fn dict_i64(dict: CFDictionaryRef, key: CFStringRef) -> Option<i64> {
        let val = unsafe { CFDictionaryGetValue(dict, key) };
        if val.is_null() || unsafe { CFGetTypeID(val) != CFNumberGetTypeID() } {
            return None;
        }
        let mut out = 0i64;
        let ok = unsafe {
            CFNumberGetValue(
                val,
                K_CF_NUMBER_SINT64_TYPE,
                (&mut out as *mut i64).cast::<c_void>(),
            )
        };
        (ok != 0).then_some(out)
    }

    fn dict_bool(dict: CFDictionaryRef, key: CFStringRef) -> Option<bool> {
        let val = unsafe { CFDictionaryGetValue(dict, key) };
        if val.is_null() || unsafe { CFGetTypeID(val) != CFBooleanGetTypeID() } {
            return None;
        }
        Some(unsafe { CFBooleanGetValue(val) != 0 })
    }

    fn decode_err() -> AppError {
        AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into())
    }

    pub(super) fn transcode_heic(
        bytes: &[u8],
        preference: TranscodeOutputPreference,
        max_output_bytes: usize,
    ) -> AppResult<TranscodedImage> {
        let cf_len = CFIndex::try_from(bytes.len()).map_err(|_| decode_err())?;
        let cf_data = CfOwned::new(unsafe { CFDataCreate(ptr::null(), bytes.as_ptr(), cf_len) })
            .ok_or_else(decode_err)?;

        let source_ptr = unsafe { CGImageSourceCreateWithData(cf_data.as_ptr(), ptr::null()) };
        let source = CfOwned::new(source_ptr.cast::<c_void>()).ok_or_else(decode_err)?;
        if unsafe { CGImageSourceGetCount(source_ptr) } == 0 {
            return Err(decode_err());
        }

        // Inspect dimensions and alpha metadata BEFORE allocating pixel buffers.
        let props =
            CfOwned::new(unsafe { CGImageSourceCopyPropertiesAtIndex(source_ptr, 0, ptr::null()) })
                .ok_or_else(decode_err)?;
        let raw_w = dict_i64(props.as_ptr(), unsafe { kCGImagePropertyPixelWidth })
            .and_then(|v| u32::try_from(v).ok())
            .ok_or_else(decode_err)?;
        let raw_h = dict_i64(props.as_ptr(), unsafe { kCGImagePropertyPixelHeight })
            .and_then(|v| u32::try_from(v).ok())
            .ok_or_else(decode_err)?;
        validate_dimensions(raw_w, raw_h)?;

        let metadata_has_alpha = dict_bool(props.as_ptr(), unsafe { kCGImagePropertyHasAlpha });

        // Decode at full native resolution with EXIF orientation baked into pixels.
        let max_edge = i64::from(raw_w.max(raw_h));
        let max_edge_num = cf_number_i64(max_edge).ok_or_else(decode_err)?;
        let decode_keys = unsafe {
            [
                kCGImageSourceCreateThumbnailFromImageAlways,
                kCGImageSourceCreateThumbnailWithTransform,
                kCGImageSourceThumbnailMaxPixelSize,
                kCGImageSourceShouldCacheImmediately,
            ]
        };
        let decode_vals = unsafe {
            [
                kCFBooleanTrue,
                kCFBooleanTrue,
                max_edge_num.as_ptr(),
                kCFBooleanTrue,
            ]
        };
        let decode_opts = cf_dictionary(&decode_keys, &decode_vals).ok_or_else(decode_err)?;

        let cg_image = CgImageOwned::new(unsafe {
            CGImageSourceCreateThumbnailAtIndex(source_ptr, 0, decode_opts.as_ptr())
        })
        .ok_or_else(decode_err)?;

        // Re-validate post-transform dimensions in case metadata differed from decoded frame.
        let decoded_w = u32::try_from(unsafe { CGImageGetWidth(cg_image.as_ptr()) })
            .map_err(|_| decode_err())?;
        let decoded_h = u32::try_from(unsafe { CGImageGetHeight(cg_image.as_ptr()) })
            .map_err(|_| decode_err())?;
        validate_dimensions(decoded_w, decoded_h)?;

        // ImageIO omits `kCGImagePropertyHasAlpha` for opaque HEIC containers and
        // sets it to `true` when the container carries an alpha auxiliary plane.
        let has_alpha = metadata_has_alpha.unwrap_or(false);

        let encode_png = matches!(preference, TranscodeOutputPreference::ForcePng) || has_alpha;
        let (uti_str, mime) = if encode_png {
            ("public.png", "image/png")
        } else {
            ("public.jpeg", "image/jpeg")
        };

        let uti = cf_string(uti_str).ok_or_else(decode_err)?;
        let out_data_ptr = unsafe { CFDataCreateMutable(ptr::null(), 0) };
        let out_data = CfOwned::new(out_data_ptr.cast::<c_void>()).ok_or_else(decode_err)?;

        let dest_ptr =
            unsafe { CGImageDestinationCreateWithData(out_data_ptr, uti.as_ptr(), 1, ptr::null()) };
        let dest = CfOwned::new(dest_ptr.cast::<c_void>()).ok_or_else(decode_err)?;

        let encode_props = if encode_png {
            None
        } else {
            let quality = cf_number_f64(JPEG_QUALITY).ok_or_else(decode_err)?;
            let keys = unsafe { [kCGImageDestinationLossyCompressionQuality] };
            let vals = [quality.as_ptr()];
            let dict = cf_dictionary(&keys, &vals).ok_or_else(decode_err)?;
            Some((quality, dict))
        };
        let props_ptr = encode_props
            .as_ref()
            .map(|(_, d)| d.as_ptr())
            .unwrap_or(ptr::null());

        unsafe {
            CGImageDestinationAddImage(dest_ptr, cg_image.as_ptr(), props_ptr);
        }
        let finalized = unsafe { CGImageDestinationFinalize(dest_ptr) != 0 };
        drop(dest);
        drop(encode_props);
        drop(source);

        if !finalized {
            return Err(decode_err());
        }

        let out_len = unsafe { CFDataGetLength(out_data.as_ptr()) };
        let byte_len = usize::try_from(out_len).map_err(|_| decode_err())?;
        if byte_len == 0 {
            return Err(decode_err());
        }
        if byte_len > max_output_bytes {
            return Err(AppError::InvalidRequest(HEIC_TOO_LARGE_ERROR.into()));
        }
        let ptr = unsafe { CFDataGetBytePtr(out_data.as_ptr()) };
        if ptr.is_null() {
            return Err(decode_err());
        }
        let out_bytes = unsafe { std::slice::from_raw_parts(ptr, byte_len) }.to_vec();

        Ok(TranscodedImage {
            mime,
            bytes: out_bytes,
        })
    }

    #[cfg(test)]
    pub(super) fn encode_heic_with_exif_orientation(
        source_image_bytes: &[u8],
        orientation: i64,
    ) -> Option<Vec<u8>> {
        #[link(name = "ImageIO", kind = "framework")]
        extern "C" {
            static kCGImagePropertyOrientation: CFStringRef;
            fn CGImageSourceCreateImageAtIndex(
                isrc: CGImageSourceRef,
                index: usize,
                options: CFDictionaryRef,
            ) -> CGImageRef;
        }

        let cf_len = CFIndex::try_from(source_image_bytes.len()).ok()?;
        let cf_data = CfOwned::new(unsafe {
            CFDataCreate(ptr::null(), source_image_bytes.as_ptr(), cf_len)
        })?;
        let source_ptr = unsafe { CGImageSourceCreateWithData(cf_data.as_ptr(), ptr::null()) };
        let _source = CfOwned::new(source_ptr.cast::<c_void>())?;
        let cg_image = CgImageOwned::new(unsafe {
            CGImageSourceCreateImageAtIndex(source_ptr, 0, ptr::null())
        })?;

        let uti = cf_string("public.heic")?;
        let out_data_ptr = unsafe { CFDataCreateMutable(ptr::null(), 0) };
        let out_data = CfOwned::new(out_data_ptr.cast::<c_void>())?;
        let dest_ptr =
            unsafe { CGImageDestinationCreateWithData(out_data_ptr, uti.as_ptr(), 1, ptr::null()) };
        let dest = CfOwned::new(dest_ptr.cast::<c_void>())?;
        let orient_num = cf_number_i64(orientation)?;
        let keys = unsafe { [kCGImagePropertyOrientation] };
        let vals = [orient_num.as_ptr()];
        let props = cf_dictionary(&keys, &vals)?;

        unsafe {
            CGImageDestinationAddImage(dest_ptr, cg_image.as_ptr(), props.as_ptr());
        }
        let finalized = unsafe { CGImageDestinationFinalize(dest_ptr) != 0 };
        drop(dest);
        if !finalized {
            return None;
        }
        let out_len = unsafe { CFDataGetLength(out_data.as_ptr()) };
        if out_len <= 0 {
            return None;
        }
        let ptr = unsafe { CFDataGetBytePtr(out_data.as_ptr()) };
        (!ptr.is_null())
            .then(|| unsafe { std::slice::from_raw_parts(ptr, out_len as usize) }.to_vec())
    }
}

#[cfg(target_os = "windows")]
mod windows_wic {
    use std::ptr;

    use windows::Win32::Foundation::{
        HGLOBAL, RPC_E_CHANGED_MODE, S_FALSE, S_OK, WINCODEC_ERR_COMPONENTNOTFOUND,
        WINCODEC_ERR_UNKNOWNIMAGEFORMAT,
    };
    use windows::Win32::Graphics::Imaging::{
        CLSID_WICImagingFactory, GUID_ContainerFormatJpeg, GUID_ContainerFormatPng,
        GUID_WICPixelFormat24bppBGR, GUID_WICPixelFormat32bppBGRA, IWICBitmapSource,
        IWICImagingFactory, IWICMetadataQueryReader, IWICPixelFormatInfo2, WICBitmapDitherTypeNone,
        WICBitmapEncoderNoCache, WICBitmapPaletteTypeCustom, WICBitmapTransformFlipHorizontal,
        WICBitmapTransformFlipVertical, WICBitmapTransformOptions, WICBitmapTransformRotate180,
        WICBitmapTransformRotate270, WICBitmapTransformRotate90, WICDecodeMetadataCacheOnDemand,
    };
    use windows::Win32::System::Com::StructuredStorage::{
        CreateStreamOnHGlobal, GetHGlobalFromStream, PropVariantClear, PROPBAG2, PROPVARIANT,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED, STATFLAG_NONAME, STATSTG,
    };
    use windows::Win32::System::Memory::{GlobalLock, GlobalUnlock};
    use windows::Win32::System::Variant::{VARIANT, VT_R4, VT_UI2, VT_UI4};
    use windows_core::{Interface, PCWSTR, PWSTR};

    use super::{
        validate_dimensions, TranscodeOutputPreference, TranscodedImage, HEIC_DECODE_FAILED_ERROR,
        HEIC_TOO_LARGE_ERROR, HEIC_UNSUPPORTED_ERROR, JPEG_QUALITY,
    };
    use crate::error::{AppError, AppResult};

    struct ComGuard {
        should_uninit: bool,
    }

    impl ComGuard {
        fn init() -> AppResult<Self> {
            let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            if hr == S_OK || hr == S_FALSE {
                Ok(Self {
                    should_uninit: true,
                })
            } else if hr == RPC_E_CHANGED_MODE {
                Ok(Self {
                    should_uninit: false,
                })
            } else {
                Err(AppError::InvalidRequest(HEIC_UNSUPPORTED_ERROR.into()))
            }
        }
    }

    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.should_uninit {
                unsafe { CoUninitialize() };
            }
        }
    }

    struct PropVariantGuard(PROPVARIANT);

    impl Drop for PropVariantGuard {
        fn drop(&mut self) {
            let _ = unsafe { PropVariantClear(&mut self.0) };
        }
    }

    struct GlobalLockGuard {
        handle: HGLOBAL,
        ptr: *const u8,
    }

    impl GlobalLockGuard {
        fn lock(handle: HGLOBAL) -> Option<Self> {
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
            let _ = unsafe { GlobalUnlock(self.handle) };
        }
    }

    fn wide_null(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn read_exif_orientation(reader: &IWICMetadataQueryReader) -> Option<u16> {
        for query in ["System.Photo.Orientation", "/app1/ifd/{ushort=274}"] {
            let wide = wide_null(query);
            let mut prop = PropVariantGuard(PROPVARIANT::default());
            if unsafe { reader.GetMetadataByName(PCWSTR::from_raw(wide.as_ptr()), &mut prop.0) }
                .is_ok()
            {
                let value = unsafe {
                    let inner = &*prop.0.Anonymous.Anonymous;
                    match inner.vt {
                        VT_UI2 => Some(inner.Anonymous.uiVal),
                        VT_UI4 => u16::try_from(inner.Anonymous.ulVal).ok(),
                        _ => None,
                    }
                };
                if let Some(orient) = value {
                    return Some(orient);
                }
            }
        }
        None
    }

    fn transform_for_exif_orientation(orientation: u16) -> Option<WICBitmapTransformOptions> {
        // WIC performs rotation before flip when combining flags.
        match orientation {
            2 => Some(WICBitmapTransformFlipHorizontal),
            3 => Some(WICBitmapTransformRotate180),
            4 => Some(WICBitmapTransformFlipVertical),
            5 => Some(WICBitmapTransformOptions(
                WICBitmapTransformRotate90.0 | WICBitmapTransformFlipHorizontal.0,
            )),
            6 => Some(WICBitmapTransformRotate90),
            7 => Some(WICBitmapTransformOptions(
                WICBitmapTransformRotate270.0 | WICBitmapTransformFlipHorizontal.0,
            )),
            8 => Some(WICBitmapTransformRotate270),
            _ => None,
        }
    }

    fn map_decoder_error(err: &windows_core::Error) -> AppError {
        const MF_E_TOPO_CODEC_NOT_FOUND: windows_core::HRESULT =
            windows_core::HRESULT(0xC00D_5212_u32 as i32);
        let code = err.code();
        if code == WINCODEC_ERR_COMPONENTNOTFOUND
            || code == WINCODEC_ERR_UNKNOWNIMAGEFORMAT
            || code == MF_E_TOPO_CODEC_NOT_FOUND
        {
            AppError::InvalidRequest(HEIC_UNSUPPORTED_ERROR.into())
        } else {
            AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into())
        }
    }

    pub(super) fn transcode_heic(
        bytes: &[u8],
        preference: TranscodeOutputPreference,
        max_output_bytes: usize,
    ) -> AppResult<TranscodedImage> {
        let _com = ComGuard::init()?;

        let factory: IWICImagingFactory =
            unsafe { CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER) }
                .map_err(|_| AppError::InvalidRequest(HEIC_UNSUPPORTED_ERROR.into()))?;

        let in_stream = unsafe { factory.CreateStream() }
            .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;
        unsafe { in_stream.InitializeFromMemory(bytes) }
            .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;

        let decoder = unsafe {
            factory.CreateDecoderFromStream(
                &*in_stream,
                ptr::null(),
                WICDecodeMetadataCacheOnDemand,
            )
        }
        .map_err(|e| map_decoder_error(&e))?;

        let frame = unsafe { decoder.GetFrame(0) }.map_err(|e| map_decoder_error(&e))?;

        let (mut width, mut height) = (0u32, 0u32);
        unsafe { frame.GetSize(&mut width, &mut height) }
            .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;
        validate_dimensions(width, height)?;

        let has_alpha = unsafe { frame.GetPixelFormat() }
            .ok()
            .and_then(|fmt| unsafe { factory.CreateComponentInfo(&fmt) }.ok())
            .and_then(|info| info.cast::<IWICPixelFormatInfo2>().ok())
            .and_then(|info2| unsafe { info2.SupportsTransparency() }.ok())
            .map(|supported| supported.as_bool())
            .unwrap_or(false);

        let orientation = unsafe { frame.GetMetadataQueryReader() }
            .ok()
            .and_then(|reader| read_exif_orientation(&reader))
            .unwrap_or(1);

        let source: IWICBitmapSource =
            if let Some(transform) = transform_for_exif_orientation(orientation) {
                let rotator = unsafe { factory.CreateBitmapFlipRotator() }
                    .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;
                unsafe { rotator.Initialize(&*frame, transform) }
                    .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;
                rotator
                    .cast::<IWICBitmapSource>()
                    .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?
            } else {
                frame
                    .cast::<IWICBitmapSource>()
                    .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?
            };

        let (mut out_w, mut out_h) = (0u32, 0u32);
        unsafe { source.GetSize(&mut out_w, &mut out_h) }
            .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;
        validate_dimensions(out_w, out_h)?;

        let encode_png = matches!(preference, TranscodeOutputPreference::ForcePng) || has_alpha;
        let (container_guid, target_pixel_fmt, mime) = if encode_png {
            (
                GUID_ContainerFormatPng,
                GUID_WICPixelFormat32bppBGRA,
                "image/png",
            )
        } else {
            (
                GUID_ContainerFormatJpeg,
                GUID_WICPixelFormat24bppBGR,
                "image/jpeg",
            )
        };

        let converter = unsafe { factory.CreateFormatConverter() }
            .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;
        unsafe {
            converter.Initialize(
                &source,
                &target_pixel_fmt,
                WICBitmapDitherTypeNone,
                None,
                0.0,
                WICBitmapPaletteTypeCustom,
            )
        }
        .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;

        let out_stream = unsafe { CreateStreamOnHGlobal(HGLOBAL::default(), true) }
            .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;
        let encoder = unsafe { factory.CreateEncoder(&container_guid, ptr::null()) }
            .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;
        unsafe { encoder.Initialize(&out_stream, WICBitmapEncoderNoCache) }
            .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;

        let mut frame_encode = None;
        let mut prop_bag = None;
        unsafe { encoder.CreateNewFrame(&mut frame_encode, &mut prop_bag) }
            .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;
        let frame_encode = frame_encode
            .ok_or_else(|| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;

        if let (false, Some(bag)) = (encode_png, prop_bag.as_ref()) {
            let mut prop_name = wide_null("ImageQuality");
            let prop = PROPBAG2 {
                pstrName: PWSTR::from_raw(prop_name.as_mut_ptr()),
                ..PROPBAG2::default()
            };
            let mut val = VARIANT::default();
            unsafe {
                let inner = &mut *val.Anonymous.Anonymous;
                inner.vt = VT_R4;
                inner.Anonymous.fltVal = JPEG_QUALITY as f32;
                let _ = bag.Write(1, &prop, &val);
            }
        }

        unsafe { frame_encode.Initialize(prop_bag.as_ref()) }
            .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;
        unsafe { frame_encode.SetSize(out_w, out_h) }
            .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;
        let mut negotiated_fmt = target_pixel_fmt;
        unsafe { frame_encode.SetPixelFormat(&mut negotiated_fmt) }
            .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;
        unsafe { frame_encode.WriteSource(&*converter, ptr::null()) }
            .map_err(|e| map_decoder_error(&e))?;
        unsafe { frame_encode.Commit() }
            .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;
        unsafe { encoder.Commit() }
            .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;

        let mut stat = STATSTG::default();
        unsafe { out_stream.Stat(&mut stat, STATFLAG_NONAME) }
            .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;
        let byte_len = usize::try_from(stat.cbSize)
            .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;
        if byte_len == 0 {
            return Err(AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()));
        }
        if byte_len > max_output_bytes {
            return Err(AppError::InvalidRequest(HEIC_TOO_LARGE_ERROR.into()));
        }

        let hglobal = unsafe { GetHGlobalFromStream(&out_stream) }
            .map_err(|_| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;
        let locked = GlobalLockGuard::lock(hglobal)
            .ok_or_else(|| AppError::InvalidRequest(HEIC_DECODE_FAILED_ERROR.into()))?;
        let out_bytes = unsafe { std::slice::from_raw_parts(locked.ptr, byte_len) }.to_vec();

        Ok(TranscodedImage {
            mime,
            bytes: out_bytes,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    #[test]
    fn detects_heic_extensions_and_isobmff_brands_without_matching_avif() {
        assert!(is_heic_extension("heic"));
        assert!(is_heic_extension("HEIC"));
        assert!(is_heic_extension(".heif"));
        assert!(!is_heic_extension("jpg"));
        assert!(!is_heic_extension("avif"));

        // Major & compatible HEIC/HEIF brands.
        for header in [
            b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic".as_slice(),
            b"\x00\x00\x00\x18ftypheix\x00\x00\x00\x00mif1heix".as_slice(),
            b"\x00\x00\x00\x18ftyphevc\x00\x00\x00\x00hevcmsf1".as_slice(),
            b"\x00\x00\x00\x18ftyphevx\x00\x00\x00\x00mif1hevx".as_slice(),
            b"\x00\x00\x00\x18ftypmif1\x00\x00\x00\x00mif1heic".as_slice(),
            b"\x00\x00\x00\x18ftypmsf1\x00\x00\x00\x00msf1hevc".as_slice(),
            b"\x00\x00\x00\x18ftypmiaf\x00\x00\x00\x00mif1heic".as_slice(),
        ] {
            assert!(is_heic_isobmff(header), "expected HEIC for {header:?}");
        }

        // AVIF with `mif1` compatible brand (both major=avif and major=miaf) MUST NOT match HEIC.
        assert!(!is_heic_isobmff(
            b"\x00\x00\x00\x1cftypavif\x00\x00\x00\x00avifmif1miaf"
        ));
        assert!(!is_heic_isobmff(
            b"\x00\x00\x00\x1cftypavis\x00\x00\x00\x00avismsf1miaf"
        ));
        assert!(!is_heic_isobmff(
            b"\x00\x00\x00\x1cftypmiaf\x00\x00\x00\x00avifmif1heic"
        ));
        assert!(!is_heic_isobmff(
            b"\x00\x00\x00\x1cftypmiaf\x00\x00\x00\x00mif1avisheic"
        ));

        // Common MP4 / MOV / M4V / M4A containers whose compatible brands include `hevc`/`mif1`
        // MUST NOT be misclassified as HEIC.
        for video_header in [
            b"\x00\x00\x00\x1cftypmp42\x00\x00\x00\x00mp42hevcmif1".as_slice(),
            b"\x00\x00\x00\x1cftypmp41\x00\x00\x00\x00mp41hevcisom".as_slice(),
            b"\x00\x00\x00\x1cftypisom\x00\x00\x00\x00isomhevcmp41".as_slice(),
            b"\x00\x00\x00\x1cftypiso2\x00\x00\x00\x00iso2hevcmp41".as_slice(),
            b"\x00\x00\x00\x1cftypqt  \x00\x00\x00\x00qt  hevcmif1".as_slice(),
            b"\x00\x00\x00\x1cftypM4V \x00\x00\x00\x00M4V hevcmp42".as_slice(),
            b"\x00\x00\x00\x1cftypM4A \x00\x00\x00\x00M4A mif1mp42".as_slice(),
        ] {
            assert!(
                !is_heic_isobmff(video_header),
                "expected non-HEIC for video/audio container {video_header:?}"
            );
        }

        // Extension gating: non-image attachments (e.g. `.mp4`/`.mov`) must never trigger
        // magic-byte HEIC transcode, while empty/image extensions still detect disguised HEIC.
        let heic_magic = b"\x00\x00\x00\x18ftypmif1\x00\x00\x00\x00mif1heic";
        assert!(!is_heic_candidate(heic_magic, "mp4"));
        assert!(!is_heic_candidate(heic_magic, "mov"));
        assert!(!is_heic_candidate(heic_magic, "bin"));
        assert!(is_heic_candidate(heic_magic, ""));
        assert!(is_heic_candidate(heic_magic, "jpg"));
        assert!(is_heic_candidate(b"not-magic", "heic"));

        // Non-HEIC formats pass through.
        assert!(!is_heic_isobmff(b"\x89PNG\r\n\x1a\n"));
        assert!(!is_heic_isobmff(b"\xff\xd8\xff\xe0\x00\x10JFIF"));
        assert!(!is_heic_isobmff(b"short"));
    }

    #[test]
    fn non_heic_files_pass_through_unchanged() {
        let png = b"\x89PNG\r\n\x1a\n";
        assert_eq!(
            transcode_non_web_image_for_upload(png, "png", 1024 * 1024).unwrap(),
            None
        );
    }

    #[test]
    fn rejects_oversized_input_and_extreme_dimensions() {
        let huge = vec![0u8; MAX_TRANSCODE_INPUT_BYTES + 1];
        let err = transcode_non_web_image_for_upload(&huge, "heic", 1024 * 1024).unwrap_err();
        assert!(err.to_string().contains("图片尺寸或体积过大"));

        assert!(validate_dimensions(0, 100).is_err());
        assert!(validate_dimensions(MAX_TRANSCODE_DIMENSION + 1, 10).is_err());
        assert!(validate_dimensions(16_000, 16_000).is_err());
        assert!(validate_dimensions(4032, 3024).is_ok());
    }

    #[test]
    fn returns_clear_chinese_error_for_corrupt_or_unsupported_heic() {
        let bogus_heic = b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heicINVALID";
        let err = transcode_non_web_image_for_upload(bogus_heic, "heic", 1024 * 1024).unwrap_err();
        let msg = err.to_string();
        assert!(
            msg.contains("HEIC") && msg.contains("JPG/PNG"),
            "expected readable Chinese HEIC error, got: {msg}"
        );
    }

    #[test]
    fn rejects_spoofed_heic_as_decode_failed_not_unsupported_or_passthrough() {
        use image::codecs::png::PngEncoder;
        use image::{ExtendedColorType, ImageEncoder};

        let mut png_bytes = Vec::new();
        PngEncoder::new(&mut png_bytes)
            .write_image(&[180u8; 4 * 4 * 3], 4, 4, ExtendedColorType::Rgb8)
            .unwrap();

        let spoofed_cases: &[(&str, &[u8], &str)] = &[
            (
                "mp4-isom-as-heic",
                b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2mp41",
                "heic",
            ),
            (
                "mp4-mp42-as-heic",
                b"\x00\x00\x00\x1cftypmp42\x00\x00\x00\x00mp42hevcmif1",
                "heic",
            ),
            (
                "mp4-isom-as-heif",
                b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2mp41",
                "heif",
            ),
            (
                "random-bytes-as-heic",
                b"not-an-image-random-garbage-bytes",
                "heic",
            ),
            ("empty-bytes-as-heic", b"", "heic"),
            ("png-bytes-as-heic", &png_bytes, "heic"),
        ];

        for (label, bytes, ext) in spoofed_cases {
            let err = transcode_non_web_image_for_upload(bytes, ext, 1024 * 1024)
                .expect_err(&format!("{label} must fail instead of returning Ok"));
            let msg = err.to_string();
            assert!(
                msg.contains(HEIC_DECODE_FAILED_ERROR),
                "{label}: expected HEIC_DECODE_FAILED_ERROR, got: {msg}"
            );
            assert!(
                !msg.contains(HEIC_UNSUPPORTED_ERROR),
                "{label}: must NOT report HEIC_UNSUPPORTED_ERROR, got: {msg}"
            );
        }

        // Normal non-HEIC images and video files still pass through untouched as Ok(None).
        for (bytes, ext) in [
            (png_bytes.as_slice(), "png"),
            (b"\xff\xd8\xff\xe0\x00\x10JFIF".as_slice(), "jpg"),
            (b"RIFF\x10\x00\x00\x00WEBPVP8 ".as_slice(), "webp"),
            (b"GIF89a\x01\x00\x01\x00".as_slice(), "gif"),
            (
                b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2mp41".as_slice(),
                "mp4",
            ),
            (
                b"\x00\x00\x00\x18ftypqt  \x00\x00\x00\x00qt  ".as_slice(),
                "mov",
            ),
        ] {
            assert_eq!(
                transcode_non_web_image_for_upload(bytes, ext, 1024 * 1024).unwrap(),
                None,
                "expected Ok(None) passthrough for .{ext}"
            );
        }
    }

    #[test]
    fn valid_heic_magic_reaches_platform_decoder_while_spoofed_short_circuits() {
        // Simulate a platform lacking a HEIF codec (e.g., Windows without HEIF Image Extensions).
        for (label, bytes) in [
            (
                "ftypisom",
                b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2mp41".as_slice(),
            ),
            (
                "ftypmp42",
                b"\x00\x00\x00\x1cftypmp42\x00\x00\x00\x00mp42hevcmif1".as_slice(),
            ),
            ("garbage", b"random garbage bytes".as_slice()),
            ("empty", b"".as_slice()),
        ] {
            let mut decoder_called = false;
            let err = transcode_heic_with_preference_and_decoder(
                bytes,
                TranscodeOutputPreference::AutoJpegOrPng,
                1024 * 1024,
                |_, _, _| {
                    decoder_called = true;
                    Err(AppError::InvalidRequest(HEIC_UNSUPPORTED_ERROR.into()))
                },
            )
            .expect_err(&format!("{label} must fail"));
            assert!(
                !decoder_called,
                "{label} must short-circuit before calling platform decoder"
            );
            assert!(
                err.to_string().contains(HEIC_DECODE_FAILED_ERROR),
                "{label}: expected HEIC_DECODE_FAILED_ERROR, got: {err}"
            );
            assert!(!err.to_string().contains(HEIC_UNSUPPORTED_ERROR));
        }

        // Valid HEIC/HEIF ISO-BMFF headers must still enter the platform decoder and
        // preserve HEIC_UNSUPPORTED_ERROR when the OS truly lacks HEIF codec support.
        for header in [
            b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic".as_slice(),
            b"\x00\x00\x00\x18ftypheix\x00\x00\x00\x00mif1heix".as_slice(),
            b"\x00\x00\x00\x18ftyphevc\x00\x00\x00\x00hevcmsf1".as_slice(),
            b"\x00\x00\x00\x18ftyphevx\x00\x00\x00\x00mif1hevx".as_slice(),
            b"\x00\x00\x00\x18ftypmif1\x00\x00\x00\x00mif1heic".as_slice(),
            b"\x00\x00\x00\x18ftypmsf1\x00\x00\x00\x00msf1hevc".as_slice(),
        ] {
            let mut decoder_called = false;
            let err = transcode_heic_with_preference_and_decoder(
                header,
                TranscodeOutputPreference::AutoJpegOrPng,
                1024 * 1024,
                |_, _, _| {
                    decoder_called = true;
                    Err(AppError::InvalidRequest(HEIC_UNSUPPORTED_ERROR.into()))
                },
            )
            .unwrap_err();
            assert!(
                decoder_called,
                "valid HEIC header {header:?} must reach platform decoder"
            );
            assert!(
                err.to_string().contains(HEIC_UNSUPPORTED_ERROR),
                "valid HEIC header must preserve HEIC_UNSUPPORTED_ERROR, got: {err}"
            );
        }
    }

    #[test]
    fn rejects_malformed_ftyp_box_sizes_and_non_heic_major_brands() {
        // P1-4: malformed ftyp box_size (0, 1, 4, 8, 12, 15, non-4B-aligned 17,
        // truncated 12B, or box_size > bytes.len() including 0x1000 and u32::MAX)
        // must fail fast as HEIC_DECODE_FAILED_ERROR without invoking platform decoder.
        let mut oversized_64 = vec![0u8; 64];
        oversized_64[..24].copy_from_slice(b"\x00\x00\x10\x00ftypheic\x00\x00\x00\x00mif1heic");
        let mut u32max_64 = vec![0u8; 64];
        u32max_64[..24].copy_from_slice(b"\xff\xff\xff\xffftypheic\x00\x00\x00\x00mif1heic");

        let invalid_cases: Vec<(&str, Vec<u8>)> = vec![
            (
                "box_size=0",
                b"\x00\x00\x00\x00ftypheic\x00\x00\x00\x00mif1heic".to_vec(),
            ),
            (
                "box_size=1",
                b"\x00\x00\x00\x01ftypheic\x00\x00\x00\x00mif1heic".to_vec(),
            ),
            (
                "box_size=4",
                b"\x00\x00\x00\x04ftypheic\x00\x00\x00\x00mif1heic".to_vec(),
            ),
            (
                "box_size=8",
                b"\x00\x00\x00\x08ftypheic\x00\x00\x00\x00mif1heic".to_vec(),
            ),
            (
                "box_size=12",
                b"\x00\x00\x00\x0cftypheic\x00\x00\x00\x00mif1heic".to_vec(),
            ),
            (
                "box_size=15",
                b"\x00\x00\x00\x0fftypheic\x00\x00\x00\x00mif1heic".to_vec(),
            ),
            (
                "box_size=17-unaligned",
                b"\x00\x00\x00\x11ftypheic\x00\x00\x00\x00mif1heic".to_vec(),
            ),
            ("truncated-12B", b"\x00\x00\x00\x18ftypheic".to_vec()),
            (
                "box_size-exceeds-len-24B",
                b"\x00\x00\x10\x00ftypheic\x00\x00\x00\x00mif1heic".to_vec(),
            ),
            ("box_size=0x1000-on-64B", oversized_64),
            ("box_size=u32::MAX-on-64B", u32max_64),
            // P2-2: non-HEIC major brands with hevc/heic compatible brands must be rejected.
            (
                "major=iso5-compat=hevc",
                b"\x00\x00\x00\x18ftypiso5\x00\x00\x00\x00iso5hevc".to_vec(),
            ),
            (
                "major=dash-compat=hevc",
                b"\x00\x00\x00\x18ftypdash\x00\x00\x00\x00dashhevc".to_vec(),
            ),
            (
                "major=FAKE-compat=heic",
                b"\x00\x00\x00\x18ftypFAKE\x00\x00\x00\x00FAKEheic".to_vec(),
            ),
            (
                "major=miaf-without-heic-compat",
                b"\x00\x00\x00\x10ftypmiaf\x00\x00\x00\x00".to_vec(),
            ),
        ];

        for (label, bytes) in &invalid_cases {
            let mut decoder_called = false;
            let err = transcode_heic_with_preference_and_decoder(
                bytes,
                TranscodeOutputPreference::AutoJpegOrPng,
                1024 * 1024,
                |_, _, _| {
                    decoder_called = true;
                    Err(AppError::InvalidRequest(HEIC_UNSUPPORTED_ERROR.into()))
                },
            )
            .expect_err(&format!("{label} must fail"));
            assert!(
                !decoder_called,
                "{label} must short-circuit before calling platform decoder"
            );
            assert!(
                err.to_string().contains(HEIC_DECODE_FAILED_ERROR),
                "{label}: expected HEIC_DECODE_FAILED_ERROR, got: {err}"
            );
            assert!(!err.to_string().contains(HEIC_UNSUPPORTED_ERROR));
        }

        // Valid 16-byte minimal ftyp + whitelisted major brands + 64-byte truncated sample of valid 72-byte ftyp.
        for valid in [
            b"\x00\x00\x00\x10ftypheic\x00\x00\x00\x00".as_slice(),
            b"\x00\x00\x00\x18ftypheim\x00\x00\x00\x00mif1heim".as_slice(),
            b"\x00\x00\x00\x18ftypheis\x00\x00\x00\x00mif1heis".as_slice(),
            b"\x00\x00\x00\x18ftyphevm\x00\x00\x00\x00msf1hevm".as_slice(),
            b"\x00\x00\x00\x18ftyphevs\x00\x00\x00\x00msf1hevs".as_slice(),
            b"\x00\x00\x00\x18ftypmiaf\x00\x00\x00\x00mif1heic".as_slice(),
        ] {
            assert!(is_heic_isobmff(valid), "expected valid HEIC for {valid:?}");
        }
        // Header sample of 64 bytes for a real HEIC file whose ftyp box is 72 bytes (0x48):
        // `is_heic_isobmff` (header sniff) accepts it, while full-buffer transcode rejects truncated 64B file.
        let mut header_sample_72 = vec![0u8; 64];
        header_sample_72[..24].copy_from_slice(b"\x00\x00\x00\x48ftypheic\x00\x00\x00\x00mif1heic");
        assert!(is_heic_isobmff(&header_sample_72));
        let mut full_72 = vec![0u8; 72];
        full_72[..24].copy_from_slice(b"\x00\x00\x00\x48ftypheic\x00\x00\x00\x00mif1heic");
        let mut called = false;
        let _ = transcode_heic_with_preference_and_decoder(
            &full_72,
            TranscodeOutputPreference::AutoJpegOrPng,
            1024 * 1024,
            |_, _, _| {
                called = true;
                Err(AppError::InvalidRequest(HEIC_UNSUPPORTED_ERROR.into()))
            },
        );
        assert!(
            called,
            "complete 72-byte ftyp box must reach platform decoder"
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_rejects_spoofed_heic_without_misreporting_unsupported() {
        for (label, bytes) in [
            (
                "ftypisom",
                b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2mp41".as_slice(),
            ),
            (
                "ftypmp42",
                b"\x00\x00\x00\x1cftypmp42\x00\x00\x00\x00mp42hevcmif1".as_slice(),
            ),
            ("garbage", b"completely random non-heic payload".as_slice()),
            ("empty", b"".as_slice()),
        ] {
            let err = transcode_non_web_image_for_upload(bytes, "heic", 1024 * 1024)
                .expect_err(&format!("Windows must reject spoofed {label} .heic"));
            let msg = err.to_string();
            assert!(
                msg.contains(HEIC_DECODE_FAILED_ERROR),
                "Windows {label}: expected HEIC_DECODE_FAILED_ERROR, got: {msg}"
            );
            assert!(
                !msg.contains(HEIC_UNSUPPORTED_ERROR),
                "Windows {label}: must NOT report HEIC_UNSUPPORTED_ERROR, got: {msg}"
            );
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    #[test]
    fn linux_returns_explicit_unsupported_heic_message() {
        let header = b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic";
        let err = transcode_non_web_image_for_upload(header, "heic", 1024 * 1024).unwrap_err();
        assert!(err.to_string().contains(HEIC_UNSUPPORTED_ERROR));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_transcodes_opaque_heic_to_jpeg_transparent_heic_to_png_and_bakes_exif_orientation() {
        use image::codecs::png::PngEncoder;
        use image::{ExtendedColorType, ImageEncoder};

        let dir = tempfile::tempdir().unwrap();

        // 1. Opaque RGB PNG -> HEIC via /usr/bin/sips -> must transcode to valid JPEG (FF D8 FF).
        let rgb_png_path = dir.path().join("opaque.png");
        let rgb_heic_path = dir.path().join("opaque.heic");
        let mut rgb_png = Vec::new();
        let (w, h) = (16u32, 8u32);
        let rgb_pixels: Vec<u8> = (0..(w * h))
            .flat_map(|i| [((i * 13) % 255) as u8, 120, 40])
            .collect();
        PngEncoder::new(&mut rgb_png)
            .write_image(&rgb_pixels, w, h, ExtendedColorType::Rgb8)
            .unwrap();
        std::fs::write(&rgb_png_path, &rgb_png).unwrap();

        let status = std::process::Command::new("/usr/bin/sips")
            .args([
                "-s",
                "format",
                "heic",
                &rgb_png_path.to_string_lossy(),
                "--out",
                &rgb_heic_path.to_string_lossy(),
            ])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .expect("run /usr/bin/sips");
        assert!(status.success() && rgb_heic_path.exists());

        let heic_bytes = std::fs::read(&rgb_heic_path).unwrap();
        assert!(is_heic_isobmff(&heic_bytes));

        let transcoded = transcode_non_web_image_for_upload(&heic_bytes, "heic", 16 * 1024 * 1024)
            .unwrap()
            .expect("expected HEIC transcode result");
        assert_eq!(transcoded.mime, "image/jpeg");
        assert!(
            transcoded.bytes.starts_with(&[0xff, 0xd8, 0xff]),
            "expected JPEG magic bytes FF D8 FF"
        );
        // Verify transcoded JPEG is genuinely decodable by macOS ImageIO with expected dimensions.
        let out_jpg = dir.path().join("decoded.jpg");
        std::fs::write(&out_jpg, &transcoded.bytes).unwrap();
        let sips_info = std::process::Command::new("/usr/bin/sips")
            .args([
                "-g",
                "format",
                "-g",
                "pixelWidth",
                "-g",
                "pixelHeight",
                &out_jpg.to_string_lossy(),
            ])
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&sips_info.stdout);
        assert!(stdout.contains("format: jpeg"), "sips output: {stdout}");
        assert!(stdout.contains("pixelWidth: 16"), "sips output: {stdout}");
        assert!(stdout.contains("pixelHeight: 8"), "sips output: {stdout}");

        // 2. Output size limit enforcement.
        let too_tight = transcode_non_web_image_for_upload(&heic_bytes, "heic", 16).unwrap_err();
        assert!(too_tight.to_string().contains("图片尺寸或体积过大"));

        // 3. Transparent RGBA PNG -> HEIC via sips -> must preserve alpha as PNG.
        let alpha_png_path = dir.path().join("alpha.png");
        let alpha_heic_path = dir.path().join("alpha.heic");
        let mut alpha_png = Vec::new();
        let mut rgba_pixels = vec![255u8; (w * h * 4) as usize];
        rgba_pixels[3] = 0; // transparent top-left pixel
        PngEncoder::new(&mut alpha_png)
            .write_image(&rgba_pixels, w, h, ExtendedColorType::Rgba8)
            .unwrap();
        std::fs::write(&alpha_png_path, &alpha_png).unwrap();

        let alpha_status = std::process::Command::new("/usr/bin/sips")
            .args([
                "-s",
                "format",
                "heic",
                &alpha_png_path.to_string_lossy(),
                "--out",
                &alpha_heic_path.to_string_lossy(),
            ])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(alpha_status.success() && alpha_heic_path.exists());
        let alpha_heic_bytes = std::fs::read(&alpha_heic_path).unwrap();
        let alpha_out =
            transcode_non_web_image_for_upload(&alpha_heic_bytes, "heic", 16 * 1024 * 1024)
                .unwrap()
                .expect("expected alpha HEIC transcode");
        assert_eq!(alpha_out.mime, "image/png");
        assert!(alpha_out.bytes.starts_with(b"\x89PNG\r\n\x1a\n"));

        // 4. Real EXIF Orientation=6 HEIC (16x8 landscape pixels tagged 90 deg CW ->
        //    must bake orientation into upright 8x16 JPEG so portrait iPhone photos don't lie sideways).
        let exif6_heic = macos::encode_heic_with_exif_orientation(&rgb_png, 6)
            .expect("encode EXIF orientation=6 HEIC");
        assert!(is_heic_isobmff(&exif6_heic));
        let rot_out = transcode_non_web_image_for_upload(&exif6_heic, "heic", 16 * 1024 * 1024)
            .unwrap()
            .unwrap();
        assert_eq!(rot_out.mime, "image/jpeg");
        let rot_jpg = dir.path().join("rotated_out.jpg");
        std::fs::write(&rot_jpg, &rot_out.bytes).unwrap();
        let rot_info = std::process::Command::new("/usr/bin/sips")
            .args([
                "-g",
                "pixelWidth",
                "-g",
                "pixelHeight",
                &rot_jpg.to_string_lossy(),
            ])
            .output()
            .unwrap();
        let rot_stdout = String::from_utf8_lossy(&rot_info.stdout);
        assert!(
            rot_stdout.contains("pixelWidth: 8"),
            "expected EXIF-baked upright width 8, got sips output: {rot_stdout}"
        );
        assert!(
            rot_stdout.contains("pixelHeight: 16"),
            "expected EXIF-baked upright height 16, got sips output: {rot_stdout}"
        );
    }
}
