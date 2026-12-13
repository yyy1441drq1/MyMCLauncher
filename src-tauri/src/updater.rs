use crate::download::{make_http_client, sha256_file, TransferMeter};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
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
    pub zip_file: Option<String>,
    pub zip_sha256: String,
    pub zip_size: u64,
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
            label: "GitHub 国内加速 (gh-proxy.com)".into(),
            base_url: format!("https://gh-proxy.com/{GITHUB_FEED_BASE}"),
            manifest_url: format!("https://gh-proxy.com/{GITHUB_FEED_BASE}{MANIFEST_NAME}"),
        },
        UpdateFeed {
            label: "GitHub 国内加速 (ghfast.top)".into(),
            base_url: format!("https://ghfast.top/{GITHUB_FEED_BASE}"),
            manifest_url: format!("https://ghfast.top/{GITHUB_FEED_BASE}{MANIFEST_NAME}"),
        },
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
            label: "GitHub 国内加速 (edgeone)".into(),
            base_url: format!("https://edgeone.gh-proxy.org/{GITHUB_FEED_BASE}"),
            manifest_url: format!("https://edgeone.gh-proxy.org/{GITHUB_FEED_BASE}{MANIFEST_NAME}"),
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
    let zip_file = data
        .get("zipFile")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| s.to_lowercase().ends_with(".zip") && !s.contains('/') && !s.contains('\\'))
        .map(String::from);
    let zip_sha256 = data
        .get("zipSha256")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_lowercase())
        .filter(|s| s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit()))
        .unwrap_or_default();
    let zip_size = data.get("zipSize").and_then(|v| v.as_u64()).unwrap_or(0);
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
        zip_file,
        zip_sha256,
        zip_size,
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

        // Prefer compressed ZIP (~50% smaller) when published in manifest; fall back to raw EXE
        let use_zip = manifest.zip_file.is_some();
        let target_total = if use_zip && manifest.zip_size > 0 {
            manifest.zip_size
        } else {
            manifest.size
        };

        // Prefer staging right next to current_exe() so the final rename is an instant atomic NTFS move
        let stage_path = staging_path_for(data_root, &manifest.version);
        let mut urls: Vec<String> = Vec::new();
        if let Some(zip_name) = &manifest.zip_file {
            for f in &feeds {
                let u = format!("{}{}", f.base_url, zip_name);
                if !urls.contains(&u) {
                    urls.push(u);
                }
            }
        } else {
            urls.push(manifest.download_url.clone());
            for f in &feeds {
                let u = format!("{}{}", f.base_url, manifest.file);
                if !urls.contains(&u) {
                    urls.push(u);
                }
            }
        }

        if let Ok(mut g) = self.inner.lock() {
            g.snapshot.total = Some(target_total);
            if urls.len() > 1 {
                g.snapshot.source_label = format!(
                    "多源并发加速（{} 个节点{}）",
                    urls.len(),
                    if use_zip { " · 压缩包" } else { "" }
                );
            }
        }
        (self.on_change)();

        let on_progress = Arc::new({
            let inner = self.inner.clone();
            let on_change = self.on_change.clone();
            move |transferred: u64, total: u64, speed: u64| {
                let pct = if total > 0 {
                    ((transferred.saturating_mul(100) / total) as u32).min(100)
                } else {
                    0
                };
                if let Ok(mut g) = inner.lock() {
                    g.snapshot.progress = Some(pct);
                    g.snapshot.speed = Some(speed);
                    g.snapshot.transferred = Some(transferred);
                    g.snapshot.total = Some(total);
                }
                (on_change)();
            }
        });

        let mut last_err = String::from("下载更新失败");
        let mut downloaded_ok = false;

        if use_zip {
            let zip_stage = PathBuf::from(format!("{}.zip", stage_path.to_string_lossy()));
            let zip_res = download_multi_source_file(
                &urls,
                &zip_stage,
                &manifest.zip_sha256,
                manifest.zip_size,
                FileMagic::Zip,
                on_progress.clone(),
            )
            .await;
            match zip_res {
                Ok(_) => {
                    match extract_verified_exe_from_zip(
                        &zip_stage,
                        &stage_path,
                        &manifest.file,
                        &manifest.sha256,
                        manifest.size,
                    ) {
                        Ok(_) => {
                            let _ = fs::remove_file(&zip_stage);
                            downloaded_ok = true;
                        }
                        Err(e) => {
                            let _ = fs::remove_file(&zip_stage);
                            last_err = e;
                        }
                    }
                }
                Err(e) => {
                    let _ = fs::remove_file(&zip_stage);
                    last_err = e;
                }
            }
        }

        // If ZIP wasn't available or failed, download EXE directly via multi-source Range chunker
        if !downloaded_ok {
            let mut exe_urls: Vec<String> = vec![manifest.download_url.clone()];
            for f in &feeds {
                let u = format!("{}{}", f.base_url, manifest.file);
                if !exe_urls.contains(&u) {
                    exe_urls.push(u);
                }
            }
            match download_multi_source_file(
                &exe_urls,
                &stage_path,
                &manifest.sha256,
                manifest.size,
                FileMagic::PeExe,
                on_progress.clone(),
            )
            .await
            {
                Ok(_) => downloaded_ok = true,
                Err(e) => last_err = e,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FileMagic {
    PeExe,
    Zip,
}

impl FileMagic {
    fn matches(self, bytes: &[u8]) -> bool {
        match self {
            FileMagic::PeExe => bytes.len() >= 2 && bytes[0] == b'M' && bytes[1] == b'Z',
            FileMagic::Zip => {
                bytes.len() >= 4
                    && bytes[0] == b'P'
                    && bytes[1] == b'K'
                    && bytes[2] == 0x03
                    && bytes[3] == 0x04
            }
        }
    }

    fn err_msg(self) -> &'static str {
        match self {
            FileMagic::PeExe => "下载的文件不是有效的 Windows 程序",
            FileMagic::Zip => "下载的文件不是有效的 ZIP 压缩包",
        }
    }
}

const RANGE_CHUNK_SIZE: u64 = 192 * 1024; // 192 KB per Range slice for finer work stealing

fn make_worker_http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(format!("PIZZA-Launcher/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(8))
        .read_timeout(Duration::from_secs(8))
        .tcp_keepalive(Duration::from_secs(15))
        .pool_max_idle_per_host(2)
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

fn parse_total_from_content_range(header: &str) -> Option<u64> {
    let (_, total_str) = header.rsplit_once('/')?;
    total_str.trim().parse::<u64>().ok().filter(|&n| n > 0)
}

async fn probe_total_size(urls: &[String]) -> Option<u64> {
    let mut set = tokio::task::JoinSet::new();
    for url in urls.iter().cloned() {
        set.spawn(async move {
            let cli = make_worker_http_client();
            let resp = cli
                .get(&url)
                .header(reqwest::header::RANGE, "bytes=0-0")
                .timeout(Duration::from_secs(8))
                .send()
                .await
                .ok()?;
            if resp.status() == reqwest::StatusCode::PARTIAL_CONTENT {
                if let Some(cr) = resp
                    .headers()
                    .get(reqwest::header::CONTENT_RANGE)
                    .and_then(|v| v.to_str().ok())
                {
                    return parse_total_from_content_range(cr);
                }
            }
            if resp.status().is_success() {
                return resp.content_length().filter(|&n| n > 0);
            }
            None
        });
    }
    while let Some(res) = set.join_next().await {
        if let Ok(Some(sz)) = res {
            set.abort_all();
            return Some(sz);
        }
    }
    None
}

struct ChunkSlot {
    start: u64,
    end: u64, // inclusive
    done: bool,
    in_flight_since: Option<Instant>,
    in_flight_sources: Vec<usize>,
    hedges: u32,
}

struct SourceHealth {
    failures: u32,
    dead: bool,
    range_unsupported: bool,
}

struct SchedulerState {
    chunks: Vec<ChunkSlot>,
    sources: Vec<SourceHealth>,
    completed_chunks: usize,
    last_err: String,
}

enum NextChunk {
    Work {
        idx: usize,
        start: u64,
        end: u64,
        is_hedge: bool,
    },
    Wait,
    DoneAll,
    SourceDead,
}

impl SchedulerState {
    fn all_sources_dead(&self) -> bool {
        self.sources.iter().all(|s| s.dead)
    }

    fn healthy_source_count(&self) -> usize {
        self.sources.iter().filter(|s| !s.dead).count()
    }

    fn next_for(&mut self, source_idx: usize) -> NextChunk {
        if self.completed_chunks >= self.chunks.len() {
            return NextChunk::DoneAll;
        }
        if self.sources[source_idx].dead {
            return NextChunk::SourceDead;
        }
        // 1. Prefer unstarted Pending chunks first
        for (idx, slot) in self.chunks.iter_mut().enumerate() {
            if !slot.done && slot.in_flight_since.is_none() {
                slot.in_flight_since = Some(Instant::now());
                slot.in_flight_sources.push(source_idx);
                return NextChunk::Work {
                    idx,
                    start: slot.start,
                    end: slot.end,
                    is_hedge: false,
                };
            }
        }
        // 2. Hedged tail retry: steal slow in-flight chunks once no pending chunks remain
        let multi_healthy = self.healthy_source_count() > 1;
        let hedge_delay = if multi_healthy {
            Duration::from_millis(1500)
        } else {
            Duration::from_millis(2800)
        };
        let mut best: Option<(usize, Duration)> = None;
        for (idx, slot) in self.chunks.iter().enumerate() {
            if slot.done || slot.hedges >= 3 {
                continue;
            }
            let Some(since) = slot.in_flight_since else {
                continue;
            };
            let elapsed = since.elapsed();
            if elapsed < hedge_delay {
                continue;
            }
            if multi_healthy && slot.in_flight_sources.contains(&source_idx) {
                continue;
            }
            if best.map(|(_, d)| elapsed > d).unwrap_or(true) {
                best = Some((idx, elapsed));
            }
        }
        if let Some((idx, _)) = best {
            let slot = &mut self.chunks[idx];
            slot.hedges += 1;
            slot.in_flight_since = Some(Instant::now());
            if !slot.in_flight_sources.contains(&source_idx) {
                slot.in_flight_sources.push(source_idx);
            }
            return NextChunk::Work {
                idx,
                start: slot.start,
                end: slot.end,
                is_hedge: true,
            };
        }
        NextChunk::Wait
    }

    fn release_failed(
        &mut self,
        chunk_idx: usize,
        source_idx: usize,
        err: String,
        fatal_source: bool,
        range_unsupported: bool,
    ) -> bool {
        self.last_err = err;
        let src = &mut self.sources[source_idx];
        src.failures += 1;
        if range_unsupported {
            src.range_unsupported = true;
            src.dead = true;
        } else if fatal_source || src.failures >= 3 {
            src.dead = true;
        }
        let slot = &mut self.chunks[chunk_idx];
        if let Some(pos) = slot.in_flight_sources.iter().position(|&s| s == source_idx) {
            slot.in_flight_sources.remove(pos);
        }
        if !slot.done && slot.in_flight_sources.is_empty() {
            slot.in_flight_since = None;
            return true; // chunk fully returned to Pending; caller may reset chunk progress
        }
        false
    }
}

async fn download_ranged_multi_source<F>(
    urls: &[String],
    dest: &Path,
    expected_sha256: &str,
    total_size: u64,
    magic: FileMagic,
    on_progress: Arc<F>,
) -> Result<(), String>
where
    F: Fn(u64, u64, u64) + Send + Sync + 'static,
{
    if let Some(p) = dest.parent() {
        fs::create_dir_all(p).map_err(|e| e.to_string())?;
    }
    let tmp = PathBuf::from(format!("{}.part", dest.to_string_lossy()));
    {
        let f = File::create(&tmp).map_err(|e| format!("无法创建临时更新文件: {e}"))?;
        f.set_len(total_size)
            .map_err(|e| format!("预分配更新文件失败: {e}"))?;
    }
    let out_file = Arc::new(Mutex::new(
        OpenOptions::new()
            .write(true)
            .open(&tmp)
            .map_err(|e| format!("打开临时更新文件失败: {e}"))?,
    ));

    let mut chunks = Vec::new();
    let mut offset = 0u64;
    while offset < total_size {
        let end = (offset + RANGE_CHUNK_SIZE - 1).min(total_size - 1);
        chunks.push(ChunkSlot {
            start: offset,
            end,
            done: false,
            in_flight_since: None,
            in_flight_sources: Vec::new(),
            hedges: 0,
        });
        offset = end + 1;
    }
    let chunk_count = chunks.len();
    let chunk_progress: Arc<Vec<AtomicU64>> = Arc::new(
        (0..chunk_count)
            .map(|_| AtomicU64::new(0))
            .collect(),
    );

    let sources: Vec<SourceHealth> = (0..urls.len())
        .map(|_| SourceHealth {
            failures: 0,
            dead: false,
            range_unsupported: false,
        })
        .collect();

    let sched = Arc::new(Mutex::new(SchedulerState {
        chunks,
        sources,
        completed_chunks: 0,
        last_err: "多源分片下载失败".into(),
    }));
    let finished_flag = Arc::new(AtomicBool::new(false));

    // Smooth progress reporter task (150ms interval, exact monotonic sum across chunks)
    let ticker = {
        let prog = chunk_progress.clone();
        let done_flag = finished_flag.clone();
        let cb = on_progress.clone();
        tokio::spawn(async move {
            let mut meter = TransferMeter::new();
            while !done_flag.load(Ordering::Relaxed) {
                tokio::time::sleep(Duration::from_millis(150)).await;
                let cur: u64 = prog
                    .iter()
                    .map(|a| a.load(Ordering::Relaxed))
                    .sum::<u64>()
                    .min(total_size);
                let (speed, _) = meter.sample(cur, total_size);
                cb(cur, total_size, speed);
            }
        })
    };

    // Spawn 3..4 independent TCP workers per mirror (up to 18 total; 6 for a single custom source)
    let workers_per_source = if urls.len() <= 1 {
        6usize.min(chunk_count)
    } else {
        (18 / urls.len()).clamp(3, 4)
    };

    let mut handles = tokio::task::JoinSet::new();
    for source_idx in 0..urls.len() {
        for _ in 0..workers_per_source {
            let sched_c = sched.clone();
            let file_c = out_file.clone();
            let prog_c = chunk_progress.clone();
            let url = urls[source_idx].clone();
            handles.spawn(async move {
                // Dedicated client per worker ensures independent TCP sockets & congestion windows
                let client = make_worker_http_client();
                loop {
                    let task = {
                        let Ok(mut g) = sched_c.lock() else {
                            break;
                        };
                        if g.all_sources_dead() {
                            break;
                        }
                        g.next_for(source_idx)
                    };
                    let (chunk_idx, start, end, is_hedge) = match task {
                        NextChunk::Work {
                            idx,
                            start,
                            end,
                            is_hedge,
                        } => (idx, start, end, is_hedge),
                        NextChunk::Wait => {
                            tokio::time::sleep(Duration::from_millis(120)).await;
                            continue;
                        }
                        NextChunk::DoneAll | NextChunk::SourceDead => break,
                    };

                    let expected_len = (end - start + 1) as usize;
                    let range_hdr = format!("bytes={start}-{end}");
                    let fetch_res: Result<Vec<u8>, (String, bool, bool)> = async {
                        let mut resp = client
                            .get(&url)
                            .header(reqwest::header::RANGE, &range_hdr)
                            .timeout(Duration::from_secs(20))
                            .send()
                            .await
                            .map_err(|e| (format!("连接失败: {e}"), false, false))?;

                        let status = resp.status();
                        if status == reqwest::StatusCode::OK {
                            return Err(("节点不支持 Range 分片".into(), true, true));
                        }
                        if status == reqwest::StatusCode::FORBIDDEN
                            || status == reqwest::StatusCode::NOT_FOUND
                        {
                            return Err((format!("HTTP {}", status.as_u16()), true, false));
                        }
                        if status != reqwest::StatusCode::PARTIAL_CONTENT {
                            return Err((format!("HTTP {}", status.as_u16()), false, false));
                        }
                        if let Some(ct) = resp
                            .headers()
                            .get(reqwest::header::CONTENT_TYPE)
                            .and_then(|v| v.to_str().ok())
                        {
                            if ct.to_lowercase().contains("text/html") {
                                return Err(("镜像返回了无效网页".into(), true, false));
                            }
                        }

                        let mut buf = Vec::with_capacity(expected_len);
                        while let Some(part) = resp
                            .chunk()
                            .await
                            .map_err(|e| (format!("读取分片失败: {e}"), false, false))?
                        {
                            if buf.len() + part.len() > expected_len + 1024 {
                                return Err(("分片返回数据超出范围".into(), true, false));
                            }
                            buf.extend_from_slice(&part);
                            if chunk_idx == 0 && buf.len() >= 4 && !magic.matches(&buf) {
                                return Err((magic.err_msg().into(), true, false));
                            }
                            // Only advance monotonic progress up to expected_len
                            let cur = (buf.len() as u64).min(expected_len as u64);
                            let _ = prog_c[chunk_idx].fetch_max(cur, Ordering::Relaxed);
                            // Early exit if a hedged sibling already completed this chunk
                            if is_hedge {
                                if let Ok(g) = sched_c.lock() {
                                    if g.chunks[chunk_idx].done {
                                        return Ok(Vec::new());
                                    }
                                }
                            }
                        }
                        if buf.len() != expected_len {
                            return Err((
                                format!("分片长度不匹配（期望 {expected_len}，实际 {}）", buf.len()),
                                false,
                                false,
                            ));
                        }
                        if chunk_idx == 0 && !magic.matches(&buf) {
                            return Err((magic.err_msg().into(), true, false));
                        }
                        Ok(buf)
                    }
                    .await;

                    match fetch_res {
                        Ok(buf) => {
                            if buf.is_empty() {
                                continue; // sibling already finished this chunk
                            }
                            let should_write = {
                                let Ok(g) = sched_c.lock() else {
                                    break;
                                };
                                !g.chunks[chunk_idx].done
                            };
                            if should_write {
                                let write_res = {
                                    let Ok(mut f) = file_c.lock() else {
                                        break;
                                    };
                                    f.seek(SeekFrom::Start(start))
                                        .and_then(|_| f.write_all(&buf))
                                };
                                if let Err(e) = write_res {
                                    if let Ok(mut g) = sched_c.lock() {
                                        g.release_failed(
                                            chunk_idx,
                                            source_idx,
                                            format!("写入分片失败: {e}"),
                                            false,
                                            false,
                                        );
                                    }
                                    continue;
                                }
                                if let Ok(mut g) = sched_c.lock() {
                                    if !g.chunks[chunk_idx].done {
                                        g.chunks[chunk_idx].done = true;
                                        g.chunks[chunk_idx].in_flight_sources.clear();
                                        g.completed_chunks += 1;
                                        prog_c[chunk_idx]
                                            .store(expected_len as u64, Ordering::Relaxed);
                                    }
                                }
                            }
                        }
                        Err((msg, fatal_src, no_range)) => {
                            if let Ok(mut g) = sched_c.lock() {
                                let reset_prog = g.release_failed(
                                    chunk_idx,
                                    source_idx,
                                    msg,
                                    fatal_src,
                                    no_range,
                                );
                                if reset_prog {
                                    prog_c[chunk_idx].store(0, Ordering::Relaxed);
                                }
                            }
                        }
                    }
                }
            });
        }
    }

    while handles.join_next().await.is_some() {}
    finished_flag.store(true, Ordering::Relaxed);
    let _ = ticker.await;
    drop(out_file);

    let (ok, err_msg, all_no_range) = {
        let g = sched.lock().map_err(|_| "调度锁异常".to_string())?;
        (
            g.completed_chunks == chunk_count,
            g.last_err.clone(),
            g.sources.iter().all(|s| s.range_unsupported),
        )
    };
    if !ok {
        let _ = fs::remove_file(&tmp);
        if all_no_range {
            return Err("所有节点均不支持 Range 分片".into());
        }
        return Err(err_msg);
    }

    // Verify full file size and SHA-256
    let meta = fs::metadata(&tmp).map_err(|e| format!("读取更新文件失败: {e}"))?;
    if meta.len() != total_size {
        let _ = fs::remove_file(&tmp);
        return Err(format!(
            "更新包大小不匹配（期望 {total_size}，实际 {}）",
            meta.len()
        ));
    }
    if expected_sha256.len() == 64 {
        let actual = sha256_file(&tmp)?;
        if actual != expected_sha256 {
            let _ = fs::remove_file(&tmp);
            return Err("更新包 SHA-256 校验失败".into());
        }
    }

    if dest.exists() {
        let _ = fs::remove_file(dest);
    }
    fs::rename(&tmp, dest).map_err(|e| format!("保存更新包失败: {e}"))?;
    on_progress(total_size, total_size, 0);
    Ok(())
}

async fn download_multi_source_file<F>(
    urls: &[String],
    dest: &Path,
    expected_sha256: &str,
    expected_size: u64,
    magic: FileMagic,
    on_progress: Arc<F>,
) -> Result<(), String>
where
    F: Fn(u64, u64, u64) + Send + Sync + 'static,
{
    if urls.is_empty() {
        return Err("没有可用的更新下载地址".into());
    }

    let known_size = if expected_size > 0 {
        expected_size
    } else {
        probe_total_size(urls).await.unwrap_or(0)
    };

    // Use multi-source Range chunker whenever the file is large enough to split
    if known_size >= RANGE_CHUNK_SIZE {
        if download_ranged_multi_source(
            urls,
            dest,
            expected_sha256,
            known_size,
            magic,
            on_progress.clone(),
        )
        .await
        .is_ok()
        {
            return Ok(());
        }
    }

    // Fallback: single-stream sequential download across mirrors (e.g., proxy strips Range or tiny file)
    let client = make_http_client();
    let mut last_err = String::from("下载更新失败");
    for url in urls {
        match download_verified_single(
            &client,
            url,
            dest,
            expected_sha256,
            expected_size,
            magic,
            |t, tot, spd| on_progress(t, tot, spd),
        )
        .await
        {
            Ok(_) => return Ok(()),
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

fn extract_verified_exe_from_zip(
    zip_path: &Path,
    dest_exe: &Path,
    expected_file: &str,
    expected_sha256: &str,
    expected_size: u64,
) -> Result<(), String> {
    let f = File::open(zip_path).map_err(|e| format!("无法打开更新压缩包: {e}"))?;
    let mut archive =
        zip::ZipArchive::new(f).map_err(|e| format!("更新压缩包已损坏: {e}"))?;

    let mut target_idx: Option<usize> = None;
    for i in 0..archive.len() {
        if let Ok(entry) = archive.by_index(i) {
            let name = entry.name();
            if name.eq_ignore_ascii_case(expected_file) {
                target_idx = Some(i);
                break;
            }
            if target_idx.is_none() && name.to_lowercase().ends_with(".exe") {
                target_idx = Some(i);
            }
        }
    }
    let idx = target_idx.ok_or_else(|| "更新压缩包内未找到可执行程序".to_string())?;
    let mut entry = archive
        .by_index(idx)
        .map_err(|e| format!("读取压缩包内容失败: {e}"))?;

    if let Some(p) = dest_exe.parent() {
        fs::create_dir_all(p).map_err(|e| e.to_string())?;
    }
    let tmp = PathBuf::from(format!("{}.extract", dest_exe.to_string_lossy()));
    let mut out = File::create(&tmp).map_err(|e| format!("创建解压文件失败: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    let mut written = 0u64;
    let mut checked_mz = false;

    loop {
        let n = entry
            .read(&mut buf)
            .map_err(|e| format!("解压更新程序失败: {e}"))?;
        if n == 0 {
            break;
        }
        if !checked_mz && n >= 2 {
            checked_mz = true;
            if buf[0] != b'M' || buf[1] != b'Z' {
                drop(out);
                let _ = fs::remove_file(&tmp);
                return Err("解压出的文件不是有效的 Windows 程序".into());
            }
        }
        hasher.update(&buf[..n]);
        out.write_all(&buf[..n])
            .map_err(|e| format!("写入解压文件失败: {e}"))?;
        written += n as u64;
    }
    out.flush().map_err(|e| e.to_string())?;
    drop(out);

    if expected_size > 0 && written != expected_size {
        let _ = fs::remove_file(&tmp);
        return Err(format!(
            "解压后程序大小不匹配（期望 {expected_size}，实际 {written}）"
        ));
    }
    if expected_sha256.len() == 64 {
        let actual = hex::encode(hasher.finalize());
        if actual != expected_sha256 {
            let _ = fs::remove_file(&tmp);
            return Err("解压后程序 SHA-256 校验失败".into());
        }
    }
    if dest_exe.exists() {
        let _ = fs::remove_file(dest_exe);
    }
    fs::rename(&tmp, dest_exe).map_err(|e| format!("保存解压程序失败: {e}"))?;
    Ok(())
}

#[cfg(test)]
pub async fn download_verified_exe<F>(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    expected_sha256: &str,
    expected_size: u64,
    on_progress: F,
) -> Result<(), String>
where
    F: FnMut(u64, u64, u64),
{
    download_verified_single(
        client,
        url,
        dest,
        expected_sha256,
        expected_size,
        FileMagic::PeExe,
        on_progress,
    )
    .await
}

async fn download_verified_single<F>(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    expected_sha256: &str,
    expected_size: u64,
    magic: FileMagic,
    mut on_progress: F,
) -> Result<(), String>
where
    F: FnMut(u64, u64, u64),
{
    let mut resp = client
        .get(url)
        .timeout(Duration::from_secs(180))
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
    let mut header_buf: Vec<u8> = Vec::with_capacity(4);
    let mut checked_magic = false;
    let mut meter = TransferMeter::new();
    let mut last_emit = Instant::now();

    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("读取更新流失败: {e}"))?
    {
        if !checked_magic {
            let need = 4usize.saturating_sub(header_buf.len());
            header_buf.extend_from_slice(&chunk[..chunk.len().min(need)]);
            if header_buf.len() >= 4 {
                checked_magic = true;
                if !magic.matches(&header_buf) {
                    drop(file);
                    let _ = fs::remove_file(&tmp);
                    return Err(magic.err_msg().into());
                }
            }
        }
        hasher.update(&chunk);
        file.write_all(&chunk)
            .map_err(|e| format!("写入更新文件失败: {e}"))?;
        transferred += chunk.len() as u64;

        if last_emit.elapsed().as_millis() >= 180 {
            let (speed, _) = meter.sample(transferred, total);
            last_emit = Instant::now();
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
        assert!(feeds[0].manifest_url.contains("gh-proxy.com"));
        assert!(feeds.iter().any(|f| f.manifest_url.contains("ghfast.top")));
        assert!(feeds.last().unwrap().manifest_url.contains("github.com"));

        let sha = "a".repeat(64);
        let zsha = "b".repeat(64);
        let raw = format!(
            r#"{{"version":"0.7.1","file":"Pizza.exe","sha256":"{sha}","size":9000000,"zipFile":"Pizza-Windows-x64.zip","zipSha256":"{zsha}","zipSize":4500000}}"#
        );
        let mf = parse_portable_manifest(&raw, &feeds[0]).unwrap();
        assert_eq!(mf.version, "0.7.1");
        assert_eq!(mf.sha256, sha);
        assert!(mf.download_url.ends_with("Pizza.exe"));
        assert_eq!(mf.zip_file.as_deref(), Some("Pizza-Windows-x64.zip"));
        assert_eq!(mf.zip_sha256, zsha);
        assert_eq!(mf.zip_size, 4500000);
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

    #[tokio::test]
    async fn downloads_ranged_multi_source_zip_and_retires_faulty_mirror() {
        // Build a real ZIP > 600 KB (3 Range chunks) containing a valid MZ payload
        let mut fake_exe = Vec::with_capacity(700 * 1024);
        fake_exe.extend_from_slice(b"MZ\x90\x00");
        // Pseudo-random incompressible bytes so ZIP stays > 600 KB (> 2 chunks)
        let mut state: u64 = 0x1234_5678_9abc_def0;
        while fake_exe.len() < 650 * 1024 {
            state = state.wrapping_mul(6364136223846793005).wrapping_add(1);
            fake_exe.extend_from_slice(&state.to_le_bytes());
        }
        let exe_sha = hex::encode(Sha256::digest(&fake_exe));

        let mut zip_bytes = Vec::new();
        {
            let cursor = std::io::Cursor::new(&mut zip_bytes);
            let mut zw = zip::ZipWriter::new(cursor);
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            zw.start_file("Pizza.exe", opts).unwrap();
            zw.write_all(&fake_exe).unwrap();
            zw.finish().unwrap();
        }
        assert!(zip_bytes.len() as u64 > RANGE_CHUNK_SIZE * 2);
        let zip_sha = hex::encode(Sha256::digest(&zip_bytes));
        let zip_len = zip_bytes.len() as u64;

        // Faulty server: always returns HTML error page
        let bad_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let bad_addr = bad_listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((mut sock, _)) = bad_listener.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 1024];
                    let _ = sock.read(&mut buf).await;
                    let resp = "HTTP/1.1 206 Partial Content\r\nContent-Type: text/html\r\nContent-Length: 19\r\nConnection: close\r\n\r\n<html>blocked</html>";
                    let _ = sock.write_all(resp.as_bytes()).await;
                });
            }
        });

        // Good Range server: serves exact HTTP 206 byte slices
        let good_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let good_addr = good_listener.local_addr().unwrap();
        let body_arc = Arc::new(zip_bytes);
        tokio::spawn(async move {
            while let Ok((mut sock, _)) = good_listener.accept().await {
                let data = body_arc.clone();
                tokio::spawn(async move {
                    let mut buf = [0u8; 2048];
                    let Ok(n) = sock.read(&mut buf).await else { return };
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let mut range: Option<(usize, usize)> = None;
                    for line in req.lines() {
                        if let Some(rest) = line.to_ascii_lowercase().strip_prefix("range: bytes=") {
                            if let Some((a, b)) = rest.trim().split_once('-') {
                                if let (Ok(s), Ok(e)) = (a.parse::<usize>(), b.parse::<usize>()) {
                                    range = Some((s, e.min(data.len() - 1)));
                                }
                            }
                        }
                    }
                    if let Some((s, e)) = range {
                        let slice = &data[s..=e];
                        let hdr = format!(
                            "HTTP/1.1 206 Partial Content\r\nContent-Type: application/zip\r\nContent-Range: bytes {s}-{e}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            data.len(),
                            slice.len()
                        );
                        let _ = sock.write_all(hdr.as_bytes()).await;
                        let _ = sock.write_all(slice).await;
                    }
                });
            }
        });

        let tmp = std::env::temp_dir().join(format!("pizza-range-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let zip_dest = tmp.join("update.zip");
        let exe_dest = tmp.join("Pizza-new.exe");

        let urls = vec![
            format!("http://{bad_addr}/Pizza-Windows-x64.zip"),
            format!("http://{good_addr}/Pizza-Windows-x64.zip"),
        ];
        download_multi_source_file(
            &urls,
            &zip_dest,
            &zip_sha,
            zip_len,
            FileMagic::Zip,
            Arc::new(|_, _, _| {}),
        )
        .await
        .unwrap();

        extract_verified_exe_from_zip(
            &zip_dest,
            &exe_dest,
            "Pizza.exe",
            &exe_sha,
            fake_exe.len() as u64,
        )
        .unwrap();

        assert_eq!(fs::read(&exe_dest).unwrap(), fake_exe);
        let _ = fs::remove_dir_all(&tmp);
    }
}
