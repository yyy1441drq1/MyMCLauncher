use crate::download::{make_http_client, sha256_file};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const GITHUB_REPO_URL: &str = "https://github.com/yyy1441drq1/MyMCLauncher";
pub const GITHUB_RELEASES_PAGE: &str =
    "https://github.com/yyy1441drq1/MyMCLauncher/releases/latest";
const GITHUB_FEED_BASE: &str =
    "https://github.com/yyy1441drq1/MyMCLauncher/releases/latest/download/";
const GITHUB_API_LATEST: &str =
    "https://api.github.com/repos/yyy1441drq1/MyMCLauncher/releases/latest";
const MANIFEST_NAME: &str = "update-portable.json";

#[derive(Debug, Clone)]
pub struct UpdateFeed {
    pub label: String,
    pub base_url: String,
    pub manifest_url: String,
}

#[derive(Debug, Clone)]
pub struct PortableManifest {
    pub version: String,
    pub file: String,
    pub download_url: String,
    pub sha256: String,
    pub size: u64,
    pub release_date: String,
    pub release_notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSnapshot {
    pub configured: bool,
    pub status: String, // idle | checking | available | up-to-date | downloading | downloaded | error
    pub available: bool,
    pub can_auto_install: bool,
    pub version: String,
    pub current_version: String,
    pub url: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub release_date: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub release_notes: String,
    #[serde(rename = "activeSource", skip_serializing_if = "String::is_empty")]
    pub source_label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<u32>,
    #[serde(rename = "bytesPerSecond", skip_serializing_if = "Option::is_none")]
    pub speed: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transferred: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl UpdateSnapshot {
    pub fn idle(current_version: &str) -> Self {
        Self {
            configured: true,
            status: "idle".into(),
            available: false,
            can_auto_install: true,
            version: current_version.to_string(),
            current_version: current_version.to_string(),
            url: GITHUB_RELEASES_PAGE.into(),
            release_date: String::new(),
            release_notes: String::new(),
            source_label: String::new(),
            progress: None,
            speed: None,
            transferred: None,
            total: None,
            error: None,
        }
    }
}

pub fn parse_semver(raw: &str) -> Option<(u64, u64, u64, String)> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let (core, pre) = match trimmed.split_once('-') {
        Some((c, p)) => (c, p.to_string()),
        None => (trimmed, String::new()),
    };
    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() != 3 {
        return None;
    }
    let major = parts[0].parse::<u64>().ok()?;
    let minor = parts[1].parse::<u64>().ok()?;
    let patch = parts[2].parse::<u64>().ok()?;
    Some((major, minor, patch, pre))
}

pub fn compare_semver(left: &str, right: &str) -> i32 {
    let (Some(a), Some(b)) = (parse_semver(left), parse_semver(right)) else {
        return 0;
    };
    if a.0 != b.0 {
        return if a.0 > b.0 { 1 } else { -1 };
    }
    if a.1 != b.1 {
        return if a.1 > b.1 { 1 } else { -1 };
    }
    if a.2 != b.2 {
        return if a.2 > b.2 { 1 } else { -1 };
    }
    match (a.3.is_empty(), b.3.is_empty()) {
        (true, false) => 1,
        (false, true) => -1,
        _ => match a.3.cmp(&b.3) {
            std::cmp::Ordering::Greater => 1,
            std::cmp::Ordering::Less => -1,
            std::cmp::Ordering::Equal => 0,
        },
    }
}

pub fn build_update_feeds(custom_feed: &str, source_pref: &str) -> Vec<UpdateFeed> {
    let trimmed = custom_feed.trim();
    if !trimmed.is_empty() {
        if trimmed.ends_with(".json") || trimmed.contains(".json?") {
            let base = trimmed
                .rsplit_once('/')
                .map(|(b, _)| format!("{b}/"))
                .unwrap_or_else(|| trimmed.to_string());
            return vec![UpdateFeed {
                label: "自定义更新源".into(),
                base_url: base,
                manifest_url: trimmed.to_string(),
            }];
        }
        let mut base = trimmed
            .trim_end_matches("update-portable.json")
            .trim_end_matches("latest.yml")
            .to_string();
        if !base.ends_with('/') {
            base.push('/');
        }
        return vec![UpdateFeed {
            label: "自定义更新源".into(),
            manifest_url: format!("{base}{MANIFEST_NAME}"),
            base_url: base,
        }];
    }

    let mirrors = vec![
        UpdateFeed {
            label: "GitHub 国内加速 (gh-proxy.org)".into(),
            base_url: format!("https://gh-proxy.org/{GITHUB_FEED_BASE}"),
            manifest_url: format!("https://gh-proxy.org/{GITHUB_FEED_BASE}{MANIFEST_NAME}"),
        },
        UpdateFeed {
            label: "GitHub 国内加速 (cdn.gh-proxy)".into(),
            base_url: format!("https://cdn.gh-proxy.org/{GITHUB_FEED_BASE}"),
            manifest_url: format!("https://cdn.gh-proxy.org/{GITHUB_FEED_BASE}{MANIFEST_NAME}"),
        },
        UpdateFeed {
            label: "GitHub 国内加速 (gh-proxy.com)".into(),
            base_url: format!("https://gh-proxy.com/{GITHUB_FEED_BASE}"),
            manifest_url: format!("https://gh-proxy.com/{GITHUB_FEED_BASE}{MANIFEST_NAME}"),
        },
    ];
    let direct = UpdateFeed {
        label: "GitHub Releases".into(),
        base_url: GITHUB_FEED_BASE.into(),
        manifest_url: format!("{GITHUB_FEED_BASE}{MANIFEST_NAME}"),
    };

    if source_pref == "mirror" {
        let mut out = mirrors;
        out.push(direct);
        out
    } else {
        let mut out = vec![direct];
        out.extend(mirrors);
        out
    }
}

pub fn parse_portable_manifest(text: &str, feed: &UpdateFeed) -> Option<PortableManifest> {
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed.starts_with('<') {
        return None;
    }
    let data: Value = serde_json::from_str(trimmed).ok()?;
    let version = data
        .get("version")
        .and_then(|v| v.as_str())?
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string();
    parse_semver(&version)?;

    let (file, download_url) = if let Some(f) = data.get("file").and_then(|v| v.as_str()) {
        if !f.to_lowercase().ends_with(".exe") || f.contains('/') || f.contains('\\') {
            return None;
        }
        (f.to_string(), format!("{}{}", feed.base_url, f))
    } else if let Some(u) = data.get("url").and_then(|v| v.as_str()) {
        if !u.starts_with("https://") && !u.starts_with("http://") {
            return None;
        }
        let fname = u
            .split('?')
            .next()
            .unwrap_or(u)
            .rsplit('/')
            .next()
            .unwrap_or("Pizza.exe")
            .to_string();
        (fname, u.to_string())
    } else {
        return None;
    };

    let sha256 = data
        .get("sha256")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_lowercase())
        .filter(|s| s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit()))
        .unwrap_or_default();
    let size = data.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
    let release_date = data
        .get("releaseDate")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let release_notes: String = data
        .get("releaseNotes")
        .or_else(|| data.get("notes"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .chars()
        .take(1200)
        .collect();

    Some(PortableManifest {
        version,
        file,
        download_url,
        sha256,
        size,
        release_date,
        release_notes,
    })
}

struct UpdaterInner {
    current_version: String,
    snapshot: UpdateSnapshot,
    feeds: Vec<UpdateFeed>,
    manifest: Option<PortableManifest>,
    staged_file: Option<PathBuf>,
}

#[derive(Clone)]
pub struct AppUpdater {
    inner: Arc<Mutex<UpdaterInner>>,
    on_change: Arc<dyn Fn() + Send + Sync>,
}

impl AppUpdater {
    pub fn new(current_version: &str, on_change: Arc<dyn Fn() + Send + Sync>) -> Self {
        Self {
            inner: Arc::new(Mutex::new(UpdaterInner {
                current_version: current_version.to_string(),
                snapshot: UpdateSnapshot::idle(current_version),
                feeds: Vec::new(),
                manifest: None,
                staged_file: None,
            })),
            on_change,
        }
    }

    pub fn snapshot(&self) -> UpdateSnapshot {
        self.inner
            .lock()
            .map(|g| g.snapshot.clone())
            .unwrap_or_else(|_| UpdateSnapshot::idle("0.0.0"))
    }

    pub fn reset_for_feed_change(&self) {
        if let Ok(mut g) = self.inner.lock() {
            let v = g.current_version.clone();
            g.snapshot = UpdateSnapshot::idle(&v);
            g.manifest = None;
            g.staged_file = None;
        }
        (self.on_change)();
    }

    pub async fn check(&self, custom_feed: &str, source_pref: &str) -> Result<UpdateSnapshot, String> {
        let current_ver = {
            let mut g = self.inner.lock().map_err(|_| "更新器状态锁异常")?;
            g.snapshot.status = "checking".into();
            g.snapshot.error = None;
            g.current_version.clone()
        };
        (self.on_change)();

        let feeds = build_update_feeds(custom_feed, source_pref);
        let client = make_http_client();

        // Race all candidate feeds concurrently so dead mirrors or slow direct GitHub never block update detection
        let mut set = tokio::task::JoinSet::new();
        for feed in feeds.iter().cloned() {
            let cli = client.clone();
            set.spawn(async move {
                let resp = cli
                    .get(&feed.manifest_url)
                    .header("Cache-Control", "no-cache")
                    .timeout(Duration::from_secs(12))
                    .send()
                    .await;
                match resp {
                    Ok(r) if r.status().is_success() => match r.text().await {
                        Ok(text) => match parse_portable_manifest(&text, &feed) {
                            Some(mf) => Ok((feed, mf)),
                            None => Err((false, "更新清单格式无效".to_string())),
                        },
                        Err(e) => Err((false, e.to_string())),
                    },
                    Ok(r) => {
                        let code = r.status().as_u16();
                        Err((code == 404, format!("HTTP {code}")))
                    }
                    Err(e) => Err((false, e.to_string())),
                }
            });
        }

        let mut matched: Option<(UpdateFeed, PortableManifest)> = None;
        let mut saw_404 = false;
        let mut last_err = String::from("无法连接更新服务器");

        while let Some(res) = set.join_next().await {
            match res {
                Ok(Ok(pair)) => {
                    matched = Some(pair);
                    set.abort_all();
                    break;
                }
                Ok(Err((is_404, msg))) => {
                    if is_404 {
                        saw_404 = true;
                    }
                    last_err = msg;
                }
                Err(e) => {
                    last_err = e.to_string();
                }
            }
        }

        let Some((feed, mut manifest)) = matched else {
            let snap = {
                let mut g = self.inner.lock().map_err(|_| "更新器状态锁异常")?;
                if saw_404 {
                    g.snapshot.status = "up-to-date".into();
                    g.snapshot.available = false;
                    g.snapshot.error = None;
                } else {
                    g.snapshot.status = "error".into();
                    g.snapshot.error = Some(format!("无法连接更新服务器（{last_err}）"));
                }
                g.snapshot.clone()
            };
            (self.on_change)();
            return Ok(snap);
        };

        let is_newer = compare_semver(&manifest.version, &current_ver) > 0;
        if is_newer && manifest.release_notes.is_empty() && custom_feed.trim().is_empty() {
            if let Ok(r) = client
                .get(GITHUB_API_LATEST)
                .timeout(Duration::from_secs(4))
                .send()
                .await
            {
                if let Ok(val) = r.json::<Value>().await {
                    if let Some(body) = val.get("body").and_then(|v| v.as_str()) {
                        manifest.release_notes = body.trim().chars().take(1200).collect();
                    }
                }
            }
        }

        let snap = {
            let mut g = self.inner.lock().map_err(|_| "更新器状态锁异常")?;
            g.feeds = feeds;
            g.snapshot.version = manifest.version.clone();
            g.snapshot.release_date = manifest.release_date.clone();
            g.snapshot.release_notes = manifest.release_notes.clone();
            g.snapshot.source_label = feed.label.clone();
            g.snapshot.error = None;
            g.snapshot.available = is_newer;
            g.snapshot.status = if is_newer {
                "available".into()
            } else {
                "up-to-date".into()
            };
            g.manifest = Some(manifest);
            g.snapshot.clone()
        };
        (self.on_change)();
        Ok(snap)
    }

    pub async fn download(&self, data_root: &Path) -> Result<UpdateSnapshot, String> {
        let (manifest, feeds) = {
            let mut g = self.inner.lock().map_err(|_| "更新器状态锁异常")?;
            if g.snapshot.status == "downloading" || g.snapshot.status == "downloaded" {
                return Ok(g.snapshot.clone());
            }
            let mf = g.manifest.clone().ok_or("请先检查更新")?;
            if !g.snapshot.available {
                return Err("当前已是最新版本".into());
            }
            g.snapshot.status = "downloading".into();
            g.snapshot.progress = Some(0);
            g.snapshot.speed = Some(0);
            g.snapshot.transferred = Some(0);
            g.snapshot.total = Some(mf.size);
            g.snapshot.error = None;
            (mf, g.feeds.clone())
        };
        (self.on_change)();

        // Prefer staging right next to current_exe() so the final rename is an instant atomic NTFS move
        let stage_path = staging_path_for(data_root, &manifest.version);
        let mut urls: Vec<String> = vec![manifest.download_url.clone()];
        for f in &feeds {
            let u = format!("{}{}", f.base_url, manifest.file);
            if !urls.contains(&u) {
                urls.push(u);
            }
        }

        let client = make_http_client();
        let mut last_err = String::from("下载更新失败");
        let mut downloaded_ok = false;

        for url in &urls {
            match download_verified_exe(
                &client,
                url,
                &stage_path,
                &manifest.sha256,
                manifest.size,
                |transferred, total, speed| {
                    let pct = if total > 0 {
                        ((transferred.saturating_mul(100) / total) as u32).min(100)
                    } else {
                        0
                    };
                    if let Ok(mut g) = self.inner.lock() {
                        g.snapshot.progress = Some(pct);
                        g.snapshot.speed = Some(speed);
                        g.snapshot.transferred = Some(transferred);
                        g.snapshot.total = Some(total);
                    }
                    (self.on_change)();
                },
            )
            .await
            {
                Ok(_) => {
                    downloaded_ok = true;
                    break;
                }
                Err(e) => {
                    last_err = e;
                }
            }
        }

        let snap = {
            let mut g = self.inner.lock().map_err(|_| "更新器状态锁异常")?;
            if downloaded_ok {
                g.staged_file = Some(stage_path);
                g.snapshot.status = "downloaded".into();
                g.snapshot.progress = Some(100);
                g.snapshot.speed = Some(0);
                g.snapshot.error = None;
            } else {
                g.snapshot.status = "error".into();
                g.snapshot.speed = Some(0);
                g.snapshot.error = Some(last_err.clone());
            }
            g.snapshot.clone()
        };
        (self.on_change)();
        if !downloaded_ok {
            return Err(last_err);
        }
        Ok(snap)
    }

    /// Perform atomic Windows self-replace: rename running EXE -> .old, move verified new EXE -> target, relaunch!
    pub fn apply_and_relaunch(&self) -> Result<(), String> {
        let (staged, expected_sha) = {
            let g = self.inner.lock().map_err(|_| "更新器状态锁异常")?;
            let p = g
                .staged_file
                .clone()
                .ok_or("更新文件尚未下载完成")?;
            let sha = g
                .manifest
                .as_ref()
                .map(|m| m.sha256.clone())
                .unwrap_or_default();
            (p, sha)
        };

        let current_exe =
            std::env::current_exe().map_err(|e| format!("无法获取当前程序路径: {e}"))?;
        let final_exe = replace_executable_atomically(&current_exe, &staged, &expected_sha)?;

        let old_exe = old_backup_path(&current_exe);
        Command::new(&final_exe)
            .arg("--cleanup-old-exe")
            .arg(&old_exe)
            .spawn()
            .map_err(|e| format!("重启新版启动器失败: {e}"))?;
        Ok(())
    }
}

fn staging_path_for(data_root: &Path, version: &str) -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let probe = dir.join(format!(".pizza-upd-check-{}", std::process::id()));
            if fs::write(&probe, b"").is_ok() {
                let _ = fs::remove_file(&probe);
                return dir.join(format!("PIZZA-{version}.exe.new"));
            }
        }
    }
    data_root
        .join("updates")
        .join(format!("PIZZA-{version}.exe.new"))
}

fn old_backup_path(exe: &Path) -> PathBuf {
    PathBuf::from(format!("{}.old", exe.to_string_lossy()))
}

/// Auto-migrate the legacy v0.5.x default filename `PIZZA-Windows-x64.exe` to `Pizza.exe`
/// during self-update, while leaving custom user-chosen filenames untouched.
fn preferred_target_exe_path(current_exe: &Path) -> PathBuf {
    if let Some(name) = current_exe.file_name().and_then(|n| n.to_str()) {
        if name.eq_ignore_ascii_case("PIZZA-Windows-x64.exe") {
            let desired = current_exe.with_file_name("Pizza.exe");
            if !desired.exists() {
                return desired;
            }
        }
    }
    current_exe.to_path_buf()
}

pub fn replace_executable_atomically(
    current_exe: &Path,
    staged_new: &Path,
    expected_sha256: &str,
) -> Result<PathBuf, String> {
    if !staged_new.is_file() {
        return Err("待安装的更新文件已不存在".into());
    }
    // Verify MZ PE header
    let head = fs::read(staged_new).map_err(|e| format!("读取更新文件失败: {e}"))?;
    if head.len() < 2 || head[0] != b'M' || head[1] != b'Z' {
        return Err("更新文件不是有效的 Windows 可执行程序".into());
    }
    drop(head);

    if expected_sha256.len() == 64 {
        let actual = sha256_file(staged_new)?;
        if actual != expected_sha256 {
            return Err("更新文件 SHA-256 校验失败，已中止替换".into());
        }
    }

    let final_exe = preferred_target_exe_path(current_exe);
    let old_exe = old_backup_path(current_exe);
    if old_exe.exists() {
        let _ = fs::remove_file(&old_exe);
    }

    // NTFS allows renaming a running EXE in place!
    fs::rename(current_exe, &old_exe)
        .map_err(|e| format!("无法暂存旧版程序（可能被安全软件拦截或无写权限）: {e}"))?;

    let move_res = fs::rename(staged_new, &final_exe).or_else(|_| {
        fs::copy(staged_new, &final_exe).and_then(|_| {
            let _ = fs::remove_file(staged_new);
            Ok(())
        })
    });

    if let Err(e) = move_res {
        // Immediate rollback so the user never loses their launcher EXE!
        let _ = fs::rename(&old_exe, current_exe);
        return Err(format!("替换新版程序失败（已自动回滚）: {e}"));
    }
    Ok(final_exe)
}

/// Clean up leftover `.old` executable after a self-update relaunch.
pub fn cleanup_old_exe_on_startup() {
    let args: Vec<String> = std::env::args().collect();
    if let Some(pos) = args.iter().position(|a| a == "--cleanup-old-exe") {
        if let Some(old_path) = args.get(pos + 1).cloned() {
            std::thread::spawn(move || {
                let p = PathBuf::from(old_path);
                for _ in 0..20 {
                    if !p.exists() || fs::remove_file(&p).is_ok() {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(250));
                }
            });
        }
    }
    // Also clean any `.old` sibling next to current_exe()
    if let Ok(exe) = std::env::current_exe() {
        let sibling = old_backup_path(&exe);
        if sibling.is_file() {
            let _ = fs::remove_file(&sibling);
        }
    }
}

pub async fn download_verified_exe<F>(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    expected_sha256: &str,
    expected_size: u64,
    mut on_progress: F,
) -> Result<(), String>
where
    F: FnMut(u64, u64, u64),
{
    let mut resp = client
        .get(url)
        .timeout(Duration::from_secs(240))
        .send()
        .await
        .map_err(|e| format!("连接更新地址失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("下载失败（HTTP {}）", resp.status().as_u16()));
    }
    if let Some(ct) = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
    {
        if ct.to_lowercase().contains("text/html") {
            return Err("镜像返回了无效网页".into());
        }
    }

    let total = resp.content_length().unwrap_or(expected_size);
    if let Some(p) = dest.parent() {
        fs::create_dir_all(p).map_err(|e| e.to_string())?;
    }
    let tmp = PathBuf::from(format!("{}.part", dest.to_string_lossy()));
    let mut file = File::create(&tmp).map_err(|e| format!("无法创建临时更新文件: {e}"))?;
    let mut hasher = Sha256::new();

    let mut transferred = 0u64;
    let mut checked_mz = false;
    let mut last_tick = Instant::now();
    let mut last_bytes = 0u64;

    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("读取更新流失败: {e}"))?
    {
        if !checked_mz && chunk.len() >= 2 {
            checked_mz = true;
            if chunk[0] != b'M' || chunk[1] != b'Z' {
                drop(file);
                let _ = fs::remove_file(&tmp);
                return Err("下载的文件不是有效的 Windows 程序".into());
            }
        }
        hasher.update(&chunk);
        file.write_all(&chunk)
            .map_err(|e| format!("写入更新文件失败: {e}"))?;
        transferred += chunk.len() as u64;

        let dt = last_tick.elapsed().as_millis() as u64;
        if dt >= 200 {
            let speed = transferred
                .saturating_sub(last_bytes)
                .saturating_mul(1000)
                / dt.max(1);
            last_tick = Instant::now();
            last_bytes = transferred;
            on_progress(transferred, total, speed);
        }
    }

    file.flush().map_err(|e| e.to_string())?;
    drop(file);

    if expected_size > 0 && transferred != expected_size {
        let _ = fs::remove_file(&tmp);
        return Err(format!(
            "更新包大小不匹配（期望 {expected_size}，实际 {transferred}）"
        ));
    }
    if expected_sha256.len() == 64 {
        let actual = hex::encode(hasher.finalize());
        if actual != expected_sha256 {
            let _ = fs::remove_file(&tmp);
            return Err("更新包 SHA-256 校验失败".into());
        }
    }

    if dest.exists() {
        let _ = fs::remove_file(dest);
    }
    fs::rename(&tmp, dest).map_err(|e| format!("保存更新包失败: {e}"))?;
    on_progress(transferred, total.max(transferred), 0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn compares_semver_and_parses_portable_manifest() {
        assert_eq!(compare_semver("0.5.0", "0.4.0"), 1);
        assert_eq!(compare_semver("0.4.0", "0.4.0"), 0);
        assert_eq!(compare_semver("1.0.0", "1.0.0-beta.1"), 1);

        let feeds = build_update_feeds("", "mirror");
        assert!(feeds[0].manifest_url.contains("gh-proxy.org"));
        assert!(feeds.last().unwrap().manifest_url.contains("github.com"));

        let sha = "a".repeat(64);
        let raw = format!(
            r#"{{"version":"0.5.0","file":"PIZZA-Windows-x64.exe","sha256":"{sha}","size":6000000}}"#
        );
        let mf = parse_portable_manifest(&raw, &feeds[0]).unwrap();
        assert_eq!(mf.version, "0.5.0");
        assert_eq!(mf.sha256, sha);
        assert!(mf.download_url.ends_with("PIZZA-Windows-x64.exe"));
    }

    #[tokio::test]
    async fn downloads_verifies_and_replaces_exe_on_chinese_path() {
        let mut fake_pe = b"MZ\x90\x00".to_vec();
        fake_pe.extend_from_slice(b"PIZZA-NEW-BINARY-V050");
        let sha = hex::encode(Sha256::digest(&fake_pe));

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let body = fake_pe.clone();
        tokio::spawn(async move {
            if let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = [0u8; 1024];
                let _ = sock.read(&mut buf).await;
                let hdr = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = sock.write_all(hdr.as_bytes()).await;
                let _ = sock.write_all(&body).await;
            }
        });

        let tmp = std::env::temp_dir()
            .join(format!("pizza-upd-{}", uuid::Uuid::new_v4()))
            .join("中文测试目录");
        fs::create_dir_all(&tmp).unwrap();
        let target_exe = tmp.join("PIZZA.exe");
        let staged = tmp.join("PIZZA-0.5.0.exe.new");
        fs::write(&target_exe, b"MZ-OLD-BINARY").unwrap();

        let client = make_http_client();
        download_verified_exe(
            &client,
            &format!("http://{addr}/PIZZA-Windows-x64.exe"),
            &staged,
            &sha,
            fake_pe.len() as u64,
            |_, _, _| {},
        )
        .await
        .unwrap();

        let final_exe = replace_executable_atomically(&target_exe, &staged, &sha).unwrap();
        assert_eq!(final_exe, target_exe);
        assert_eq!(fs::read(&target_exe).unwrap(), fake_pe);
        assert!(old_backup_path(&target_exe).is_file());
        let _ = fs::remove_dir_all(tmp.parent().unwrap());
    }

    #[test]
    fn renames_legacy_default_exe_name_to_pizza_exe_on_update() {
        let tmp = std::env::temp_dir().join(format!("pizza-upd-rename-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let legacy_exe = tmp.join("PIZZA-Windows-x64.exe");
        let staged = tmp.join("PIZZA-0.6.2.exe.new");
        let new_bytes = b"MZ\x90\x00NEW-PIZZA-EXE";
        let sha = hex::encode(Sha256::digest(new_bytes));
        fs::write(&legacy_exe, b"MZ-OLD-LEGACY").unwrap();
        fs::write(&staged, new_bytes).unwrap();

        let final_exe = replace_executable_atomically(&legacy_exe, &staged, &sha).unwrap();
        assert_eq!(final_exe, tmp.join("Pizza.exe"));
        assert!(final_exe.is_file());
        assert_eq!(fs::read(&final_exe).unwrap(), new_bytes);
        assert!(!legacy_exe.exists());
        assert!(old_backup_path(&legacy_exe).is_file());

        // Custom filenames stay untouched
        let custom = tmp.join("MyLauncher.exe");
        assert_eq!(preferred_target_exe_path(&custom), custom);
        let _ = fs::remove_dir_all(&tmp);
    }
}
