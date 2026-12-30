//! Native capture of the requesting WebView's visible preview rectangle.
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotInput {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    device_pixel_ratio: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewSnapshot {
    png_base64: String,
    width: u32,
    height: u32,
}

const MAX_SIDE: f64 = 8192.0;
const MAX_PIXELS: f64 = 16_777_216.0;

fn invalid_rect() -> AppError {
    AppError::InvalidRequest("截图区域无效、超出可见范围或尺寸过大".into())
}

fn valid_size(width: f64, height: f64) -> bool {
    (1.0..=MAX_SIDE).contains(&width)
        && (1.0..=MAX_SIDE).contains(&height)
        && width * height <= MAX_PIXELS
}

impl SnapshotInput {
    fn validate(self) -> AppResult<()> {
        let scale = self.device_pixel_ratio.unwrap_or(1.0);
        if !(0.0..=MAX_SIDE).contains(&self.x)
            || !(0.0..=MAX_SIDE).contains(&self.y)
            || !(0.0..=16.0).contains(&scale)
            || scale == 0.0
            || !valid_size(self.width, self.height)
            || !valid_size((self.width * scale).ceil(), (self.height * scale).ceil())
        {
            return Err(invalid_rect());
        }
        Ok(())
    }

    #[cfg(any(target_os = "macos", windows, test))]
    fn crop(self, width: u32, height: u32) -> AppResult<(u32, u32, u32, u32)> {
        self.validate()?;
        let scale = self.device_pixel_ratio.unwrap_or(1.0);
        let span = |start: f64, size: f64, bound: u32| {
            let first = (start * scale).round() as u32;
            let end = (((start + size) * scale).round() as u32).min(bound);
            (first, end.saturating_sub(first))
        };
        let (x, w) = span(self.x, self.width, width);
        let (y, h) = span(self.y, self.height, height);
        if !valid_size(w.into(), h.into()) {
            return Err(invalid_rect());
        }
        Ok((x, y, w, h))
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
#[tauri::command]
pub async fn capture_preview_snapshot(input: SnapshotInput) -> AppResult<PreviewSnapshot> {
    input.validate()?;
    Err(AppError::InvalidRequest(
        "当前平台暂不支持预览区域截图".into(),
    ))
}

#[cfg(any(target_os = "macos", windows, test))]
struct Capture {
    bytes: Vec<u8>,
    format: image::ImageFormat,
    crop: Option<SnapshotInput>,
}

#[cfg(any(target_os = "macos", windows, test))]
impl Capture {
    fn encode(self) -> AppResult<PreviewSnapshot> {
        use base64::{engine::general_purpose::STANDARD, Engine};
        use image::{ImageFormat, ImageReader, Limits};
        use std::io::Cursor;

        let mut reader = ImageReader::with_format(Cursor::new(self.bytes), self.format);
        let mut limits = Limits::default();
        limits.max_image_width = Some(MAX_SIDE as u32);
        limits.max_image_height = Some(MAX_SIDE as u32);
        limits.max_alloc = Some(160 * 1024 * 1024);
        reader.limits(limits);
        let image = reader
            .decode()
            .map_err(|_| AppError::FileError("无法解析预览截图".into()))?;
        let image = if let Some(input) = self.crop {
            let (x, y, w, h) = input.crop(image.width(), image.height())?;
            image.crop_imm(x, y, w, h)
        } else {
            image
        };
        let width = image.width();
        let height = image.height();
        if !valid_size(width.into(), height.into()) {
            return Err(invalid_rect());
        }
        let mut png = Cursor::new(Vec::new());
        image
            .write_to(&mut png, ImageFormat::Png)
            .map_err(|_| AppError::FileError("无法将预览截图转换为 PNG".into()))?;
        Ok(PreviewSnapshot {
            png_base64: STANDARD.encode(png.into_inner()),
            width,
            height,
        })
    }
}

#[cfg(any(target_os = "macos", windows))]
type Reply = tokio::sync::mpsc::Sender<AppResult<Capture>>;

#[cfg(any(target_os = "macos", windows))]
#[tauri::command]
pub async fn capture_preview_snapshot(
    window: tauri::WebviewWindow,
    input: SnapshotInput,
) -> AppResult<PreviewSnapshot> {
    input.validate()?;
    if window.label() != crate::tray::MAIN_WINDOW_LABEL {
        return Err(AppError::OriginViolation(
            "仅可截取桌面主窗口的预览区域".into(),
        ));
    }
    static SLOT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let slot = SLOT
        .try_acquire()
        .map_err(|_| AppError::Internal("正在截取预览区域".into()))?;
    let (reply, mut rx) = tokio::sync::mpsc::channel(1);
    // Never wait inside with_webview: the completion also needs the UI thread.
    window
        .with_webview(move |view| {
            if let Err(err) = start_capture(view, input, reply.clone()) {
                let _ = reply.try_send(Err(err));
            }
        })
        .map_err(|_| AppError::NotReady)?;
    let capture = tokio::time::timeout(std::time::Duration::from_secs(15), rx.recv())
        .await
        .map_err(|_| AppError::Internal("预览截图超时".into()))?
        .ok_or(AppError::NotReady)??;
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        capture.encode()
    })
    .await
    .map_err(|_| AppError::Internal("预览截图中断".into()))?
}

#[cfg(target_os = "macos")]
fn start_capture(
    view: tauri::webview::PlatformWebview,
    input: SnapshotInput,
    reply: Reply,
) -> AppResult<()> {
    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSImage;
    use objc2_foundation::{NSError, NSPoint, NSRect, NSSize};
    use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};

    let mtm = MainThreadMarker::new().ok_or(AppError::NotReady)?;
    // SAFETY: Tauri lends the WKWebView on the main thread during with_webview.
    // No ObjC reference crosses into the async runtime.
    let webview = unsafe { view.inner().cast::<WKWebView>().as_ref() }.ok_or(AppError::NotReady)?;
    let bounds = webview.bounds();
    // WebKit accepts points, and applies its own backing scale for Retina.
    // SAFETY: pageZoom and WKSnapshotConfiguration are available on macOS 14+.
    let zoom = unsafe { webview.pageZoom() };
    let x = input.x * zoom;
    let y = input.y * zoom;
    let w = (input.width * zoom).min(bounds.size.width - x);
    let h = (input.height * zoom).min(bounds.size.height - y);
    if !zoom.is_finite() || zoom <= 0.0 || w <= 0.0 || h <= 0.0 {
        return Err(invalid_rect());
    }
    let rect = NSRect::new(
        NSPoint::new(bounds.origin.x + x, bounds.origin.y + y),
        NSSize::new(w, h),
    );
    let pixels = webview.convertRectToBacking(rect).size;
    if !valid_size(pixels.width.ceil(), pixels.height.ceil()) {
        return Err(invalid_rect());
    }

    let done = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
        if reply.is_closed() {
            return;
        }
        let image = if error.is_null() {
            // SAFETY: On success WebKit supplies a nullable NSImage valid through this callback.
            unsafe { image.as_ref() }
        } else {
            None
        };
        let result = image
            .and_then(NSImage::TIFFRepresentation)
            .filter(|data| data.length() <= 96 * 1024 * 1024)
            .map(|data| Capture {
                bytes: data.to_vec(),
                format: image::ImageFormat::Tiff,
                crop: None,
            })
            .ok_or_else(|| AppError::Internal("WebKit 无法截取预览区域".into()));
        let _ = reply.try_send(result);
    });
    // SAFETY: rect is inside the live view. WebKit copies the block for its
    // asynchronous callback. Only the channel sender is captured by it.
    unsafe {
        let config = WKSnapshotConfiguration::new(mtm);
        config.setRect(rect);
        webview.takeSnapshotWithConfiguration_completionHandler(Some(&config), &done);
    }
    Ok(())
}

#[cfg(windows)]
fn start_capture(
    view: tauri::webview::PlatformWebview,
    input: SnapshotInput,
    reply: Reply,
) -> AppResult<()> {
    use webview2_com::{
        CapturePreviewCompletedHandler,
        Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
    };
    use windows::Win32::{
        Foundation::RECT,
        System::Com::IStream,
        UI::Shell::{IStream_Read, IStream_Reset, IStream_Size, SHCreateMemStream},
    };

    fn failed(err: windows_core::Error) -> AppError {
        AppError::Internal(format!("WebView2 预览截图失败：{err}"))
    }

    fn read_stream(stream: &IStream) -> AppResult<Vec<u8>> {
        // SAFETY: the retained in-memory stream is read on its owning COM
        // apartment after capture completion. Bound before allocating/casting.
        let len = unsafe { IStream_Size(stream) }.map_err(failed)?;
        if len == 0 || len > 128 * 1024 * 1024 {
            return Err(invalid_rect());
        }
        let mut bytes = vec![0; len as usize];
        // SAFETY: bytes is writable for exactly len bytes.
        unsafe {
            IStream_Reset(stream).map_err(failed)?;
            IStream_Read(stream, bytes.as_mut_ptr().cast(), len as u32).map_err(failed)?;
        }
        Ok(bytes)
    }

    let controller = view.controller();
    let mut bounds = RECT::default();
    // SAFETY: with_webview runs on the controller's apartment. Keep both
    // the stream and its callback there; only PNG bytes leave the apartment.
    unsafe { controller.Bounds(&mut bounds) }.map_err(failed)?;
    let width = bounds.right.saturating_sub(bounds.left);
    let height = bounds.bottom.saturating_sub(bounds.top);
    if !(1..=8192).contains(&width)
        || !(1..=8192).contains(&height)
        || width * height > 32 * 1024 * 1024
    {
        return Err(invalid_rect());
    }
    let stream = unsafe { SHCreateMemStream(None) }.ok_or(AppError::NotReady)?;
    let completed = stream.clone();
    let done = CapturePreviewCompletedHandler::create(Box::new(move |status| {
        if !reply.is_closed() {
            let result = status
                .map_err(failed)
                .and_then(|()| read_stream(&completed))
                .map(|bytes| Capture {
                    bytes,
                    format: image::ImageFormat::Png,
                    crop: Some(input),
                });
            let _ = reply.try_send(result);
        }
        Ok(())
    }));
    // SAFETY: both COM parameters live through scheduling, and WebView2
    // retains the completion handler (which owns the cloned stream).
    unsafe {
        controller
            .CoreWebView2()
            .map_err(failed)?
            .CapturePreview(
                COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                &stream,
                &done,
            )
            .map_err(failed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    fn input() -> SnapshotInput {
        serde_json::from_value(serde_json::json!({
            "x":10, "y":20, "width":100, "height":50, "devicePixelRatio":1.5
        }))
        .unwrap()
    }

    #[test]
    fn rejects_invalid_or_excessive_allocations() {
        for bad in [
            SnapshotInput { x: -1.0, ..input() },
            SnapshotInput {
                y: f64::NAN,
                ..input()
            },
            SnapshotInput {
                width: 0.0,
                ..input()
            },
            SnapshotInput {
                height: 0.9,
                ..input()
            },
            SnapshotInput {
                height: 8193.0,
                ..input()
            },
            SnapshotInput {
                width: 6000.0,
                ..input()
            },
            SnapshotInput {
                device_pixel_ratio: Some(0.0),
                ..input()
            },
            SnapshotInput {
                device_pixel_ratio: Some(f64::INFINITY),
                ..input()
            },
        ] {
            assert!(bad.validate().is_err());
        }
    }

    #[test]
    fn scales_css_edges_and_clips_to_png_extents() {
        assert_eq!(input().crop(500, 500).unwrap(), (15, 30, 150, 75));
        assert_eq!(input().crop(100, 80).unwrap(), (15, 30, 85, 50));
        assert!(input().crop(15, 200).is_err());
        let unscaled = SnapshotInput {
            device_pixel_ratio: None,
            ..input()
        };
        assert_eq!(unscaled.crop(200, 200).unwrap(), (10, 20, 100, 50));
    }
    #[test]
    fn encoded_capture_uses_actual_pixel_dimensions_and_crop_contents() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        use image::{ImageFormat, Rgb, RgbImage};
        use std::io::Cursor;

        let source = RgbImage::from_fn(100, 80, |x, y| Rgb([x as u8, y as u8, 10]));
        for (format, crop, expected) in [
            (ImageFormat::Png, Some(input()), (15, 30, 85, 50)),
            (ImageFormat::Tiff, None, (0, 0, 100, 80)),
        ] {
            let mut data = Cursor::new(Vec::new());
            source.write_to(&mut data, format).unwrap();
            let result = Capture {
                bytes: data.into_inner(),
                format,
                crop,
            }
            .encode()
            .unwrap();
            let (x, y, w, h) = expected;
            let json = serde_json::to_value(result).unwrap();
            assert_eq!(json["width"], w);
            assert_eq!(json["height"], h);
            let png = STANDARD
                .decode(json["pngBase64"].as_str().unwrap())
                .unwrap();
            let actual = image::load_from_memory_with_format(&png, ImageFormat::Png)
                .unwrap()
                .to_rgb8();
            assert_eq!(actual.dimensions(), (w, h));
            assert_eq!(actual.get_pixel(0, 0), source.get_pixel(x, y));
            assert_eq!(
                actual.get_pixel(w - 1, h - 1),
                source.get_pixel(x + w - 1, y + h - 1)
            );
        }
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    #[tokio::test]
    async fn unsupported_platform_returns_a_structured_error() {
        assert!(matches!(
            capture_preview_snapshot(input()).await,
            Err(AppError::InvalidRequest(_))
        ));
    }
}
