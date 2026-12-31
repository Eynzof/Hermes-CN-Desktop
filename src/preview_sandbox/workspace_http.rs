//! Local files do not use the artifact proxy, its CORS policy, or its HTML rewriter.
use std::io::SeekFrom;
use std::ops::Range;
use std::path::Path;

use hyper::header::{ALLOW, ORIGIN};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;

use super::*;
use crate::fs_guard::resolve_within_root_strict;

const CSP: &str = concat!(
    "sandbox allow-scripts; default-src 'none'; base-uri 'none'; form-action 'none'; ",
    "connect-src 'none'; worker-src 'none'; script-src 'self' 'unsafe-inline'; ",
    "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; ",
    "font-src 'self' data: blob:; media-src 'self' data: blob:; ",
    "frame-ancestors ",
    env!("DESKTOP_UI_SCHEME"),
    ": http://",
    env!("DESKTOP_UI_SCHEME"),
    ".localhost http://localhost:* http://127.0.0.1:*"
);

fn mime_type(name: &str) -> &'static str {
    let ext = Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default();
    match ext.to_ascii_lowercase().as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "otf" => "font/otf",
        "ttf" => "font/ttf",
        "pdf" => "application/pdf",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        "mov" => "video/quicktime",
        "flac" => "audio/flac",
        _ => "application/octet-stream",
    }
}

// HTTP's last byte is inclusive. Use an exclusive end throughout I/O.
fn byte_range(value: &str, len: u64) -> Option<Range<u64>> {
    let (unit, spec) = value.split_once('=')?;
    if !unit.eq_ignore_ascii_case("bytes") || len == 0 {
        return None;
    }
    let number = |s: &str| -> Option<u64> {
        if !s.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        s.parse().ok()
    };
    let (from, to) = spec.split_once('-')?;
    let (start, end) = if from.is_empty() {
        (len.saturating_sub(number(to)?), len)
    } else {
        let end = if to.is_empty() {
            len
        } else {
            number(to)?.saturating_add(1).min(len)
        };
        (number(from)?, end)
    };
    (start < end).then_some(start..end)
}

fn response(status: StatusCode) -> Response<SandboxBody> {
    let mut res = Response::new(Empty::new().map_err(|never| match never {}).boxed());
    *res.status_mut() = status;
    let headers = res.headers_mut();
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

pub(super) async fn serve<U: SandboxUpstream>(
    req: Request<Incoming>,
    handle: PreviewSandboxHandle,
    upstream: Arc<U>,
) -> Response<SandboxBody> {
    let expected = format!("127.0.0.1:{}", handle.port());
    let mut hosts = req.headers().get_all(HOST).iter();
    if hosts
        .next()
        .is_none_or(|h| h.as_bytes() != expected.as_bytes())
        || hosts.next().is_some()
        || req
            .uri()
            .authority()
            .is_some_and(|a| a.as_str() != expected)
    {
        return response(StatusCode::FORBIDDEN);
    }
    if !matches!(*req.method(), Method::GET | Method::HEAD) {
        let mut res = response(StatusCode::METHOD_NOT_ALLOWED);
        res.headers_mut()
            .insert(ALLOW, HeaderValue::from_static("GET, HEAD"));
        return res;
    }
    let missing = || response(StatusCode::NOT_FOUND);
    let Some((nonce, raw)) = req
        .uri()
        .path()
        .strip_prefix("/w/")
        .and_then(|p| p.split_once('/'))
    else {
        return missing();
    };
    let Some(target) = upstream.target() else {
        return missing();
    };
    if target.connection_mode == ConnectionMode::Remote {
        return missing();
    }
    let Some(root) = handle
        .roots
        .lock()
        .ok()
        .and_then(|mut roots| roots.lookup(nonce, target.epoch))
    else {
        return missing();
    };
    if raw.to_ascii_lowercase().contains("%2f") {
        return missing();
    }
    let Ok(decoded) = urlencoding::decode(raw) else {
        return missing();
    };
    let mime = mime_type(&decoded);
    let relative = decoded.into_owned();
    let Ok(Ok((file, len))) = tokio::task::spawn_blocking(move || -> AppResult<_> {
        let file = resolve_within_root_strict(&root, &relative)?.file;
        let len = file.metadata()?.len();
        Ok((file, len))
    })
    .await
    else {
        return missing();
    };

    let mut ranges = req.headers().get_all(RANGE).iter();
    let (mut res, span) = if let Some(value) = ranges.next() {
        let range = value.to_str().ok().and_then(|s| byte_range(s, len));
        let Some(span) = range.filter(|_| ranges.next().is_none()) else {
            let mut res = response(StatusCode::RANGE_NOT_SATISFIABLE);
            res.headers_mut()
                .insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));
            res.headers_mut()
                .insert(CONTENT_RANGE, format!("bytes */{len}").parse().unwrap());
            return res;
        };
        let mut res = response(StatusCode::PARTIAL_CONTENT);
        res.headers_mut().insert(
            CONTENT_RANGE,
            format!("bytes {}-{}/{len}", span.start, span.end - 1)
                .parse()
                .unwrap(),
        );
        (res, span)
    } else {
        (response(StatusCode::OK), 0..len)
    };
    let size = span.end - span.start;
    let headers = res.headers_mut();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static(mime));
    headers.insert(CONTENT_LENGTH, HeaderValue::from(size));
    headers.insert(ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    if mime.starts_with("text/html") || mime == "image/svg+xml" {
        headers.insert(CONTENT_SECURITY_POLICY, HeaderValue::from_static(CSP));
    } else if mime == "application/pdf" || mime.starts_with("image/") {
        headers.insert(
            CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(CSP_PASSIVE),
        );
    }
    // A sandbox without allow-same-origin has an opaque origin. Fonts and
    // ES modules use CORS even when relative to that document.
    let destination = req
        .headers()
        .get("sec-fetch-dest")
        .and_then(|v| v.to_str().ok());
    if ((mime.starts_with("font/") && destination == Some("font"))
        || (mime.starts_with("text/javascript") && destination == Some("script")))
        && req
            .headers()
            .get(ORIGIN)
            .is_some_and(|origin| origin == "null")
    {
        headers.insert(
            ACCESS_CONTROL_ALLOW_ORIGIN,
            HeaderValue::from_static("null"),
        );
    }
    if req.method() == Method::GET && size > 0 {
        let mut file = tokio::fs::File::from_std(file);
        if span.start != 0 && file.seek(SeekFrom::Start(span.start)).await.is_err() {
            return missing();
        }
        let stream = ReaderStream::with_capacity(file.take(size), 64 * 1024)
            .map(|chunk| chunk.map(Frame::data));
        *res.body_mut() = BodyExt::boxed(StreamBody::new(stream));
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn byte_offsets_never_overflow_or_satisfy_empty_files() {
        assert_eq!(byte_range("bytes=0-18446744073709551615", 3), Some(0..3));
        assert_eq!(byte_range("bytes=18446744073709551615-", 3), None);
        assert_eq!(byte_range("bytes=-1", 0), None);
        assert_eq!(byte_range("BYTES=-1", 1), Some(0..1));
    }
}
