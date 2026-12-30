use super::catalog::{allowed_url, Package};
use reqwest::{header::LOCATION, Client, Response};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::time::Duration;
use url::Url;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Progress {
    pub stage: &'static str,
    pub source: &'static str,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub message: String,
}

impl Progress {
    pub fn new(pkg: &Package) -> Self {
        Self {
            stage: "downloading",
            source: if pkg.mirror_url.is_some() {
                "mirror"
            } else {
                "github"
            },
            downloaded_bytes: 0,
            total_bytes: pkg.package_size_bytes,
            message: "正在下载电脑操控驱动".into(),
        }
    }

    pub fn send(&mut self, emit: &impl Fn(&Self), stage: &'static str, message: &str) {
        self.stage = stage;
        self.message = message.into();
        emit(self);
    }
}

// network_proxy's external client disables automatic redirects. Inspect every
// Location before making the request, including on the GitHub-only path.
async fn request(client: &Client, raw: &str, github: bool) -> Result<Response, String> {
    let mut url = Url::parse(raw).map_err(|_| "驱动下载地址无效")?;
    for _ in 0..=5 {
        if !allowed_url(&url, github) {
            return Err("已拒绝不安全的驱动下载地址".into());
        }
        let response = client
            .get(url.clone())
            .timeout(Duration::from_secs(180))
            .send()
            .await
            .map_err(|_| "无法连接驱动下载服务")?;
        let status = response.status();
        if status.is_success() {
            return Ok(response);
        }
        if !matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308) {
            return Err(format!("驱动下载失败（HTTP {}）", status.as_u16()));
        }
        url = response
            .headers()
            .get(LOCATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|location| url.join(location).ok())
            .ok_or("驱动下载重定向无效")?;
    }
    Err("驱动下载重定向超过 5 次".into())
}

async fn attempt(
    client: &Client,
    url: &str,
    pkg: &Package,
    progress: &mut Progress,
    emit: &impl Fn(&Progress),
) -> Result<Vec<u8>, String> {
    emit(progress);
    let mut response = request(client, url, progress.source == "github").await?;
    // Keep the exact verified bytes for extraction. Nothing on disk can be
    // swapped after verification, and a failed attempt leaves no partial file.
    let mut bytes = Vec::with_capacity(pkg.package_size_bytes as usize);
    let mut hash = Sha256::new();
    let mut last = 0;
    while let Some(chunk) = response.chunk().await.map_err(|_| "驱动下载中断")? {
        if progress.downloaded_bytes + chunk.len() as u64 > pkg.package_size_bytes {
            return Err("驱动包超过锁定大小".into());
        }
        hash.update(&chunk);
        bytes.extend_from_slice(&chunk);
        progress.downloaded_bytes = bytes.len() as u64;
        if progress.downloaded_bytes - last >= 256 * 1024
            || progress.downloaded_bytes == progress.total_bytes
        {
            emit(progress);
            last = progress.downloaded_bytes;
        }
    }
    progress.send(emit, "verifying", "正在校验 SHA-256");
    if format!("{:x}", hash.finalize()) != pkg.expected_sha256
        || progress.downloaded_bytes != progress.total_bytes
    {
        return Err("驱动包 SHA-256 或大小校验失败".into());
    }
    Ok(bytes)
}

pub(super) async fn fetch(
    client: &Client,
    pkg: &Package,
    progress: &mut Progress,
    emit: &impl Fn(&Progress),
) -> Result<Vec<u8>, String> {
    if let Some(url) = &pkg.mirror_url {
        match tokio::time::timeout(
            Duration::from_secs(180),
            attempt(client, url, pkg, progress, emit),
        )
        .await
        {
            Ok(Ok(bytes)) => return Ok(bytes),
            _ => {
                progress.source = "github";
                progress.stage = "downloading";
                progress.downloaded_bytes = 0;
                progress.message = "镜像下载或校验失败，正在改用 GitHub".into();
            }
        }
    }
    tokio::time::timeout(
        Duration::from_secs(180),
        attempt(client, &pkg.upstream_url, pkg, progress, emit),
    )
    .await
    .map_err(|_| "驱动下载超时")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use wiremock::{matchers::method, Mock, MockServer, ResponseTemplate};

    #[tokio::test]
    async fn http_error_only_shows_numeric_status() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(503))
            .mount(&server)
            .await;
        let client = Client::builder().no_proxy().build().unwrap();
        let err = request(&client, &server.uri(), true).await.unwrap_err();
        assert_eq!(err, "驱动下载失败（HTTP 503）");
    }
}
