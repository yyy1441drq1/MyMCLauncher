use sha1::{Digest as Sha1Digest, Sha1};
use sha2::Sha256;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{Notify, Semaphore};

#[derive(Debug, Clone)]
pub struct DownloadArtifact {
    pub urls: Vec<String>,
    pub target: PathBuf,
    pub sha1: Option<String>,
    pub sha256: Option<String>,
    pub size: Option<u64>,
    pub verify_zip: bool,
    pub candidates: Vec<PathBuf>,
}

#[allow(dead_code)]
impl DownloadArtifact {
    pub fn simple(urls: Vec<String>, target: PathBuf) -> Self {
        Self {
            urls,
            target,
            sha1: None,
            sha256: None,
            size: None,
            verify_zip: false,
            candidates: Vec::new(),
        }
    }
}

/// Shared cancellation & pause token passed into download/install jobs.
#[derive(Debug)]
pub struct JobToken {
    cancelled: AtomicBool,
    paused: AtomicBool,
    notify: Notify,
}

impl Default for JobToken {
    fn default() -> Self {
        Self::new()
    }
}

impl JobToken {
    pub fn new() -> Self {
        Self {
            cancelled: AtomicBool::new(false),
            paused: AtomicBool::new(false),
            notify: Notify::new(),
        }
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }

    pub fn set_paused(&self, paused: bool) {
        self.paused.store(paused, Ordering::SeqCst);
        if !paused {
            self.notify.notify_waiters();
        }
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    pub async fn checkpoint(&self) -> Result<(), String> {
        loop {
            if self.is_cancelled() {
                return Err("__CANCELLED__".into());
            }
            if !self.is_paused() {
                return Ok(());
            }
            self.notify.notified().await;
        }
    }
}

pub fn sha1_file(path: &Path) -> Result<String, String> {
    let mut f = File::open(path).map_err(|e| format!("读取文件失败: {e}"))?;
    let mut hasher = Sha1::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = f.read(&mut buf).map_err(|e| format!("读取文件失败: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

pub fn sha256_file(path: &Path) -> Result<String, String> {
    let mut f = File::open(path).map_err(|e| format!("读取文件失败: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = f.read(&mut buf).map_err(|e| format!("读取文件失败: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

pub fn verify_zip_file(path: &Path) -> Result<(), String> {
    let file = File::open(path).map_err(|e| format!("无法打开压缩包: {e}"))?;
    let _ = zip::ZipArchive::new(file).map_err(|e| format!("压缩包损坏: {e}"))?;
    Ok(())
}

pub fn verify_artifact(path: &Path, artifact: &DownloadArtifact) -> Result<(), String> {
    let meta = fs::metadata(path).map_err(|e| format!("文件不存在: {e}"))?;
    if !meta.is_file() {
        return Err("目标不是有效文件".into());
    }
    if let Some(expected_size) = artifact.size {
        if expected_size > 0 && meta.len() != expected_size {
            return Err(format!(
                "文件大小不匹配（期望 {expected_size}，实际 {}）",
                meta.len()
            ));
        }
    }
    if let Some(expected_sha1) = &artifact.sha1 {
        let clean = expected_sha1.trim().to_lowercase();
        if clean.len() == 40 {
            let actual = sha1_file(path)?;
            if actual != clean {
                return Err(format!("SHA-1 校验失败（期望 {clean}，实际 {actual}）"));
            }
        }
    }
    if let Some(expected_sha256) = &artifact.sha256 {
        let clean = expected_sha256.trim().to_lowercase();
        if clean.len() == 64 {
            let actual = sha256_file(path)?;
            if actual != clean {
                return Err(format!("SHA-256 校验失败（期望 {clean}，实际 {actual}）"));
            }
        }
    }
    if artifact.verify_zip {
        verify_zip_file(path)?;
    }
    Ok(())
}

fn try_reuse_local(artifact: &DownloadArtifact) -> bool {
    // Check target itself first
    if artifact.target.is_file() {
        let has_hash = artifact.sha1.as_ref().map(|s| s.len() == 40).unwrap_or(false)
            || artifact.sha256.as_ref().map(|s| s.len() == 64).unwrap_or(false);
        if has_hash {
            if verify_artifact(&artifact.target, artifact).is_ok() {
                return true;
            }
        } else if !artifact.verify_zip || verify_zip_file(&artifact.target).is_ok() {
            if artifact.size.map(|s| s == 0 || fs::metadata(&artifact.target).map(|m| m.len() == s).unwrap_or(false)).unwrap_or(true) {
                return true;
            }
        }
    }

    // Only reuse from external candidate roots if we have a cryptographic hash to guarantee identity
    let has_hash = artifact.sha1.as_ref().map(|s| s.len() == 40).unwrap_or(false)
        || artifact.sha256.as_ref().map(|s| s.len() == 64).unwrap_or(false);
    if !has_hash {
        return false;
    }

    for cand in &artifact.candidates {
        if cand == &artifact.target || !cand.is_file() {
            continue;
        }
        if let Some(expected_size) = artifact.size {
            if expected_size > 0 {
                if fs::metadata(cand).map(|m| m.len()).unwrap_or(0) != expected_size {
                    continue;
                }
            }
        }
        if verify_artifact(cand, artifact).is_ok() {
            if let Some(parent) = artifact.target.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let tmp = artifact.target.with_extension(format!(
                "reuse-{}.part",
                uuid::Uuid::new_v4().simple()
            ));
            if fs::copy(cand, &tmp).is_ok() && verify_artifact(&tmp, artifact).is_ok() {
                if atomic_rename(&tmp, &artifact.target).is_ok() {
                    return true;
                }
            }
            let _ = fs::remove_file(&tmp);
        }
    }
    false
}

pub fn atomic_rename(from: &Path, to: &Path) -> Result<(), String> {
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    for attempt in 0..5 {
        if to.exists() {
            let _ = fs::remove_file(to);
        }
        match fs::rename(from, to) {
            Ok(_) => return Ok(()),
            Err(e) if attempt < 4 => {
                std::thread::sleep(Duration::from_millis(60 * (attempt + 1)));
                if attempt == 3 {
                    if fs::copy(from, to).is_ok() {
                        let _ = fs::remove_file(from);
                        return Ok(());
                    }
                    return Err(format!("替换文件失败: {e}"));
                }
            }
            Err(e) => return Err(format!("替换文件失败: {e}")),
        }
    }
    Err("替换文件失败".into())
}

pub fn make_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(format!("PIZZA-Launcher/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(180))
        .pool_max_idle_per_host(16)
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

/// Direct HTTP client bypassing Windows system proxy (fallback when a stale/dead local proxy is configured).
pub fn make_direct_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(format!("PIZZA-Launcher/{}", env!("CARGO_PKG_VERSION")))
        .no_proxy()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(60))
        .pool_max_idle_per_host(8)
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

pub fn format_reqwest_error(err: &reqwest::Error) -> String {
    let mut parts = Vec::new();
    if err.is_timeout() {
        parts.push("连接超时".to_string());
    }
    let mut cur: Option<&dyn std::error::Error> = std::error::Error::source(err);
    while let Some(src) = cur {
        let msg = src.to_string();
        if !msg.is_empty() && !parts.contains(&msg) {
            parts.push(msg);
        }
        cur = src.source();
    }
    if parts.is_empty() {
        err.to_string()
    } else {
        parts.join(": ")
    }
}

/// Download a single artifact with mirror fallback, Range resume, and hash/zip verification.
pub async fn download_file<F>(
    client: &reqwest::Client,
    artifact: &DownloadArtifact,
    token: &JobToken,
    mut on_chunk: F,
) -> Result<(), String>
where
    F: FnMut(u64, u64, u64), // (current_bytes, total_bytes, delta_chunk)
{
    token.checkpoint().await?;

    let expected_size = artifact.size.unwrap_or(0);
    if try_reuse_local(artifact) {
        if expected_size > 0 {
            on_chunk(expected_size, expected_size, 0);
        }
        return Ok(());
    }

    if artifact.urls.is_empty() {
        return Err(format!(
            "{} 没有可用的下载地址",
            artifact
                .target
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("文件")
        ));
    }

    if let Some(parent) = artifact.target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }

    let part_path = PathBuf::from(format!("{}.part", artifact.target.to_string_lossy()));
    let mut last_err = String::from("下载失败");

    for round in 0..2u32 {
        for url in &artifact.urls {
            token.checkpoint().await?;

            // Attempt resume if a partial file exists and is smaller than expected size
            let mut existing_len = fs::metadata(&part_path)
                .ok()
                .filter(|m| m.is_file())
                .map(|m| m.len())
                .unwrap_or(0);
            if expected_size > 0 && existing_len >= expected_size {
                if verify_artifact(&part_path, artifact).is_ok() {
                    atomic_rename(&part_path, &artifact.target)?;
                    return Ok(());
                }
                let _ = fs::remove_file(&part_path);
                existing_len = 0;
            }

            let mut req = client.get(url);
            let using_range = existing_len > 0;
            if using_range {
                req = req.header(reqwest::header::RANGE, format!("bytes={existing_len}-"));
            }

            let resp = match req.send().await {
                Ok(r) => r,
                Err(e) => {
                    last_err = format!("{url}: {e}");
                    continue;
                }
            };

            let status = resp.status();
            if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE && using_range {
                let _ = fs::remove_file(&part_path);
                last_err = "分片续传范围无效，重试完整下载".into();
                continue;
            }
            if !status.is_success() {
                last_err = format!("HTTP {} ({url})", status.as_u16());
                continue;
            }

            let resumed = using_range && status == reqwest::StatusCode::PARTIAL_CONTENT;
            let content_len = resp.content_length().unwrap_or(0);
            let total_bytes = if expected_size > 0 {
                expected_size
            } else if resumed && content_len > 0 {
                existing_len + content_len
            } else {
                content_len
            };

            let mut file = Some(if resumed {
                match OpenOptions::new().append(true).open(&part_path) {
                    Ok(f) => f,
                    Err(e) => {
                        last_err = format!("打开临时文件失败: {e}");
                        continue;
                    }
                }
            } else {
                existing_len = 0;
                match File::create(&part_path) {
                    Ok(f) => f,
                    Err(e) => {
                        last_err = format!("创建临时文件失败: {e}");
                        continue;
                    }
                }
            });

            let mut current = existing_len;
            let mut resp = resp;
            let mut stream_ok = true;
            loop {
                if token.is_cancelled() {
                    return Err("__CANCELLED__".into());
                }
                if token.is_paused() {
                    if let Some(mut f) = file.take() {
                        let _ = f.flush();
                    }
                    token.checkpoint().await?;
                    // After resuming from pause, restart this URL loop with Range resume!
                    stream_ok = false;
                    last_err = "已恢复下载".into();
                    break;
                }
                match tokio::time::timeout(Duration::from_secs(30), resp.chunk()).await {
                    Ok(Ok(Some(chunk))) => {
                        if let Some(f) = file.as_mut() {
                            if let Err(e) = f.write_all(&chunk) {
                                last_err = format!("写入磁盘失败: {e}");
                                stream_ok = false;
                                break;
                            }
                        }
                        let n = chunk.len() as u64;
                        current += n;
                        on_chunk(current, total_bytes, n);
                    }
                    Ok(Ok(None)) => break,
                    Ok(Err(e)) => {
                        last_err = format!("读取响应流失败: {e}");
                        stream_ok = false;
                        break;
                    }
                    Err(_) => {
                        last_err = format!("下载超时 ({url})");
                        stream_ok = false;
                        break;
                    }
                }
            }

            if !stream_ok {
                continue;
            }
            if let Some(mut f) = file.take() {
                if let Err(e) = f.flush() {
                    last_err = format!("刷写文件失败: {e}");
                    continue;
                }
            }

            match verify_artifact(&part_path, artifact) {
                Ok(_) => {
                    atomic_rename(&part_path, &artifact.target)?;
                    return Ok(());
                }
                Err(e) => {
                    let _ = fs::remove_file(&part_path);
                    last_err = e;
                }
            }
        }
        if round == 0 {
            tokio::time::sleep(Duration::from_millis(350)).await;
        }
    }

    let name = artifact
        .target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("文件");
    Err(format!("{name}: {last_err}"))
}

#[allow(dead_code)]
#[derive(Debug, Clone, Copy)]
pub struct BatchProgress {
    pub bytes: u64,
    pub total: u64,
    pub speed: u64,
    pub remaining: usize,
    pub done_items: usize,
    pub total_items: usize,
}

/// Download a batch of artifacts concurrently with automatic retries and throttled progress reporting.
pub async fn download_batch<F>(
    client: &reqwest::Client,
    items: Vec<DownloadArtifact>,
    threads: usize,
    token: Arc<JobToken>,
    on_progress: F,
) -> Result<(), String>
where
    F: Fn(BatchProgress) + Send + Sync + 'static,
{
    if items.is_empty() {
        return Ok(());
    }

    // Deduplicate by lowercase target path
    let mut seen = std::collections::HashSet::new();
    let unique: Vec<DownloadArtifact> = items
        .into_iter()
        .filter(|it| seen.insert(it.target.to_string_lossy().to_lowercase()))
        .collect();

    let total_items = unique.len();
    let all_have_sizes = unique.iter().all(|it| it.size.unwrap_or(0) > 0);
    let total_bytes: u64 = if all_have_sizes {
        unique.iter().map(|it| it.size.unwrap_or(0)).sum()
    } else {
        0
    };

    let concurrency = threads.clamp(1, 64).min(total_items);
    let sem = Arc::new(Semaphore::new(concurrency));
    let done_count = Arc::new(AtomicUsize::new(0));
    let done_bytes = Arc::new(AtomicU64::new(0));
    let net_received = Arc::new(AtomicU64::new(0));
    let on_progress = Arc::new(on_progress);

    // Background ticker for smooth speed & progress reporting
    let ticker_stop = Arc::new(AtomicBool::new(false));
    let ticker_handle = {
        let stop = Arc::clone(&ticker_stop);
        let done_c = Arc::clone(&done_count);
        let done_b = Arc::clone(&done_bytes);
        let net_r = Arc::clone(&net_received);
        let cb = Arc::clone(&on_progress);
        let tok = Arc::clone(&token);
        tokio::spawn(async move {
            let mut last_net = 0u64;
            let mut last_at = Instant::now();
            while !stop.load(Ordering::Relaxed) {
                tokio::time::sleep(Duration::from_millis(200)).await;
                if stop.load(Ordering::Relaxed) || tok.is_cancelled() {
                    break;
                }
                let now = Instant::now();
                let dt_ms = now.duration_since(last_at).as_millis().max(1) as u64;
                let cur_net = net_r.load(Ordering::Relaxed);
                let speed = if tok.is_paused() {
                    0
                } else {
                    cur_net.saturating_sub(last_net).saturating_mul(1000) / dt_ms
                };
                last_net = cur_net;
                last_at = now;
                let done = done_c.load(Ordering::Relaxed);
                let bytes = if total_bytes > 0 {
                    done_b.load(Ordering::Relaxed).min(total_bytes)
                } else {
                    done as u64
                };
                let total = if total_bytes > 0 {
                    total_bytes
                } else {
                    total_items as u64
                };
                cb(BatchProgress {
                    bytes,
                    total,
                    speed,
                    remaining: total_items.saturating_sub(done),
                    done_items: done,
                    total_items,
                });
            }
        })
    };

    let mut pending: Vec<DownloadArtifact> = unique;
    let mut final_error: Option<String> = None;

    for round in 0..3u32 {
        if pending.is_empty() {
            break;
        }
        token.checkpoint().await.map_err(|e| {
            ticker_stop.store(true, Ordering::Relaxed);
            e
        })?;

        let mut handles = Vec::with_capacity(pending.len());
        let failed = Arc::new(std::sync::Mutex::new(Vec::<(DownloadArtifact, String)>::new()));

        for artifact in pending {
            let permit = sem.clone().acquire_owned().await.map_err(|_| "下载并发信号量异常".to_string())?;
            let client = client.clone();
            let tok = Arc::clone(&token);
            let done_c = Arc::clone(&done_count);
            let done_b = Arc::clone(&done_bytes);
            let net_r = Arc::clone(&net_received);
            let failed_ref = Arc::clone(&failed);

            handles.push(tokio::spawn(async move {
                let _permit = permit;
                let expected = artifact.size.unwrap_or(0);
                let mut accounted = 0u64;
                let res = download_file(&client, &artifact, &tok, |cur, _tot, delta| {
                    net_r.fetch_add(delta, Ordering::Relaxed);
                    if expected > 0 {
                        let clamped = cur.min(expected);
                        if clamped > accounted {
                            done_b.fetch_add(clamped - accounted, Ordering::Relaxed);
                            accounted = clamped;
                        }
                    }
                })
                .await;

                match res {
                    Ok(_) => {
                        if expected > accounted {
                            done_b.fetch_add(expected - accounted, Ordering::Relaxed);
                        }
                        done_c.fetch_add(1, Ordering::Relaxed);
                    }
                    Err(err) => {
                        if accounted > 0 {
                            done_b.fetch_sub(accounted, Ordering::Relaxed);
                        }
                        if err != "__CANCELLED__" {
                            if let Ok(mut g) = failed_ref.lock() {
                                g.push((artifact, err));
                            }
                        }
                    }
                }
            }));
        }

        for h in handles {
            let _ = h.await;
        }

        if token.is_cancelled() {
            ticker_stop.store(true, Ordering::Relaxed);
            ticker_handle.abort();
            return Err("__CANCELLED__".into());
        }

        let next_failed = failed
            .lock()
            .map(|mut g| std::mem::take(&mut *g))
            .unwrap_or_default();

        if next_failed.is_empty() {
            break;
        }
        if round == 2 {
            let mut msgs: Vec<String> = next_failed.into_iter().map(|(_, e)| e).collect();
            msgs.dedup();
            final_error = Some(msgs.into_iter().take(3).collect::<Vec<_>>().join(" · "));
            break;
        }
        pending = next_failed.into_iter().map(|(a, _)| a).collect();
        tokio::time::sleep(Duration::from_millis(400 * (1u64 << round))).await;
    }

    ticker_stop.store(true, Ordering::Relaxed);
    let _ = ticker_handle.await;

    if let Some(err) = final_error {
        return Err(err);
    }

    on_progress(BatchProgress {
        bytes: if total_bytes > 0 { total_bytes } else { total_items as u64 },
        total: if total_bytes > 0 { total_bytes } else { total_items as u64 },
        speed: 0,
        remaining: 0,
        done_items: total_items,
        total_items,
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn spawn_test_server(payload: Vec<u8>, fail_first: bool) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let count = Arc::new(AtomicUsize::new(0));
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let body = payload.clone();
                let c = Arc::clone(&count);
                tokio::spawn(async move {
                    let mut buf = [0u8; 2048];
                    let n = sock.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    let hit = c.fetch_add(1, Ordering::SeqCst);
                    if fail_first && hit == 0 {
                        let _ = sock
                            .write_all(b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\n\r\n")
                            .await;
                        return;
                    }
                    if req.contains("GET /bad") {
                        let _ = sock
                            .write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n")
                            .await;
                        return;
                    }
                    let hdr = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = sock.write_all(hdr.as_bytes()).await;
                    let _ = sock.write_all(&body).await;
                });
            }
        });
        format!("http://{}", addr)
    }

    #[tokio::test]
    async fn downloads_verifies_sha1_and_falls_back_on_mirror_error() {
        let payload = b"hello pizza native rust download engine!".to_vec();
        let expected_sha1 = hex::encode(Sha1::digest(&payload));
        let base = spawn_test_server(payload.clone(), false).await;

        let tmp = std::env::temp_dir().join(format!("pizza-dl-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let target = tmp.join("test.bin");

        let artifact = DownloadArtifact {
            urls: vec![format!("{base}/bad"), format!("{base}/good")],
            target: target.clone(),
            sha1: Some(expected_sha1),
            sha256: None,
            size: Some(payload.len() as u64),
            verify_zip: false,
            candidates: vec![],
        };

        let client = make_http_client();
        let token = JobToken::new();
        download_file(&client, &artifact, &token, |_, _, _| {})
            .await
            .unwrap();
        assert_eq!(fs::read(&target).unwrap(), payload);

        // Reuse from local candidate without hitting network
        let target2 = tmp.join("reused.bin");
        let artifact2 = DownloadArtifact {
            urls: vec![format!("{base}/bad")],
            target: target2.clone(),
            sha1: artifact.sha1.clone(),
            sha256: None,
            size: Some(payload.len() as u64),
            verify_zip: false,
            candidates: vec![target.clone()],
        };
        download_file(&client, &artifact2, &token, |_, _, _| {})
            .await
            .unwrap();
        assert_eq!(fs::read(&target2).unwrap(), payload);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn downloads_batch_concurrently_with_retry() {
        let payload = vec![42u8; 4096];
        let expected_sha1 = hex::encode(Sha1::digest(&payload));
        let base = spawn_test_server(payload.clone(), true).await;

        let tmp = std::env::temp_dir().join(format!("pizza-batch-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();

        let items: Vec<DownloadArtifact> = (0..6)
            .map(|i| DownloadArtifact {
                urls: vec![format!("{base}/file-{i}")],
                target: tmp.join(format!("f{i}.bin")),
                sha1: Some(expected_sha1.clone()),
                sha256: None,
                size: Some(payload.len() as u64),
                verify_zip: false,
                candidates: vec![],
            })
            .collect();

        let client = make_http_client();
        let token = Arc::new(JobToken::new());
        let seen_done = Arc::new(AtomicUsize::new(0));
        let seen_ref = Arc::clone(&seen_done);

        download_batch(&client, items, 4, token, move |p| {
            seen_ref.store(p.done_items, Ordering::Relaxed);
        })
        .await
        .unwrap();

        assert_eq!(seen_done.load(Ordering::Relaxed), 6);
        for i in 0..6 {
            assert_eq!(fs::read(tmp.join(format!("f{i}.bin"))).unwrap().len(), 4096);
        }
        let _ = fs::remove_dir_all(&tmp);
    }
}
