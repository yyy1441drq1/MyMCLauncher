use crate::content::url_encode;
use crate::download::make_http_client;
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const TERRACOTTA_VERSION: &str = "0.4.2";
const TERRACOTTA_ASSET: &str = "terracotta-0.4.2-windows-x86_64-pkg.tar.gz";
const TERRACOTTA_GITHUB_URL: &str =
    "https://github.com/burningtnt/Terracotta/releases/download/v0.4.2/terracotta-0.4.2-windows-x86_64-pkg.tar.gz";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerracottaProfile {
    pub name: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub vendor: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerracottaSnapshot {
    pub installed: bool,
    pub version: String,
    pub running: bool,
    pub downloading: bool,
    pub download_progress: Option<u32>,
    /// idle | downloading | starting | waiting | host-scanning | host-starting | host-ok | guest-connecting | guest-starting | guest-ok | exception
    pub state: String,
    pub room: Option<String>,
    pub guest_url: Option<String>,
    pub difficulty: Option<String>,
    pub profiles: Vec<TerracottaProfile>,
    pub error: Option<String>,
}

impl Default for TerracottaSnapshot {
    fn default() -> Self {
        Self {
            installed: false,
            version: TERRACOTTA_VERSION.into(),
            running: false,
            downloading: false,
            download_progress: None,
            state: "idle".into(),
            room: None,
            guest_url: None,
            difficulty: None,
            profiles: Vec::new(),
            error: None,
        }
    }
}

struct RuntimeProc {
    child: Child,
    port: u16,
    port_file: PathBuf,
}

struct Inner {
    proc: Option<RuntimeProc>,
    snapshot: TerracottaSnapshot,
}

#[derive(Clone)]
pub struct TerracottaManager {
    inner: Arc<Mutex<Inner>>,
    data_root: PathBuf,
}

impl TerracottaManager {
    pub fn new(data_root: PathBuf) -> Self {
        let installed = binary_path(&data_root).is_file();
        let mut snap = TerracottaSnapshot::default();
        snap.installed = installed;
        Self {
            inner: Arc::new(Mutex::new(Inner {
                proc: None,
                snapshot: snap,
            })),
            data_root,
        }
    }

    pub fn snapshot(&self) -> TerracottaSnapshot {
        let installed = binary_path(&self.data_root).is_file();
        let mut g = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return TerracottaSnapshot::default(),
        };
        g.snapshot.installed = installed;
        g.snapshot.clone()
    }

    /// Ensure the standalone Terracotta binary exists under `%APPDATA%\Pizza Launcher\tools\terracotta\`.
    pub async fn ensure_installed(&self, prefer_mirror: bool) -> Result<PathBuf, String> {
        let exe = binary_path(&self.data_root);
        if exe.is_file() {
            if let Ok(mut g) = self.inner.lock() {
                g.snapshot.installed = true;
            }
            return Ok(exe);
        }

        {
            let mut g = self.inner.lock().map_err(|_| "状态锁异常")?;
            if g.snapshot.downloading {
                return Err("正在下载陶瓦联机核心，请稍候".into());
            }
            g.snapshot.downloading = true;
            g.snapshot.download_progress = Some(0);
            g.snapshot.state = "downloading".into();
            g.snapshot.error = None;
        }

        let tool_dir = tools_dir(&self.data_root);
        let res = download_and_extract_terracotta(&tool_dir, prefer_mirror, &self.inner).await;

        if let Ok(mut g) = self.inner.lock() {
            g.snapshot.downloading = false;
            match &res {
                Ok(_) => {
                    g.snapshot.installed = true;
                    g.snapshot.download_progress = Some(100);
                    if g.snapshot.state == "downloading" {
                        g.snapshot.state = "idle".into();
                    }
                }
                Err(err) => {
                    g.snapshot.download_progress = None;
                    g.snapshot.state = "exception".into();
                    g.snapshot.error = Some(err.clone());
                }
            }
        }
        res
    }

    /// Ensure the headless Terracotta companion process is running and return its local HTTP port.
    async fn ensure_running(&self, prefer_mirror: bool) -> Result<u16, String> {
        // Check if existing process is alive
        let existing_port = {
            let mut g = self.inner.lock().map_err(|_| "状态锁异常")?;
            if let Some(ref mut rp) = g.proc {
                match rp.child.try_wait() {
                    Ok(None) => Some(rp.port),
                    _ => {
                        let _ = fs::remove_file(&rp.port_file);
                        g.proc = None;
                        g.snapshot.running = false;
                        None
                    }
                }
            } else {
                None
            }
        };
        if let Some(port) = existing_port {
            return Ok(port);
        }

        let exe = self.ensure_installed(prefer_mirror).await?;
        if let Ok(mut g) = self.inner.lock() {
            g.snapshot.state = "starting".into();
            g.snapshot.error = None;
        }

        let port_file = tools_dir(&self.data_root).join(format!("port-{}.json", std::process::id()));
        let _ = fs::remove_file(&port_file);

        let mut cmd = Command::new(&exe);
        cmd.args(["--hmcl2", &port_file.to_string_lossy()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("无法启动陶瓦联机核心：{e}"))?;

        let deadline = Instant::now() + Duration::from_secs(12);
        let mut bound_port: Option<u16> = None;
        while Instant::now() < deadline {
            if let Ok(raw) = fs::read_to_string(&port_file) {
                if let Ok(v) = serde_json::from_str::<Value>(&raw) {
                    if let Some(p) = v.get("port").and_then(|x| x.as_u64()) {
                        if p > 0 && p <= 65535 {
                            bound_port = Some(p as u16);
                            break;
                        }
                    }
                }
            }
            if let Ok(Some(status)) = child.try_wait() {
                let _ = fs::remove_file(&port_file);
                return Err(format!("陶瓦联机核心启动后异常退出（状态码：{status}）"));
            }
            tokio::time::sleep(Duration::from_millis(120)).await;
        }

        let Some(port) = bound_port else {
            let _ = child.kill();
            let _ = fs::remove_file(&port_file);
            return Err("等待陶瓦联机核心响应超时，请检查安全软件是否拦截".into());
        };

        {
            let mut g = self.inner.lock().map_err(|_| "状态锁异常")?;
            g.proc = Some(RuntimeProc {
                child,
                port,
                port_file,
            });
            g.snapshot.running = true;
            g.snapshot.state = "waiting".into();
        }
        Ok(port)
    }

    pub async fn start_host(&self, player: &str, prefer_mirror: bool) -> Result<TerracottaSnapshot, String> {
        let port = self.ensure_running(prefer_mirror).await?;
        let client = make_local_client();
        // Ensure clean waiting state first
        let _ = client.get(format!("http://127.0.0.1:{port}/state/ide")).send().await;
        let query = if player.trim().is_empty() {
            String::new()
        } else {
            format!("?player={}", url_encode(player.trim()))
        };
        let resp = client
            .get(format!("http://127.0.0.1:{port}/state/scanning{query}"))
            .send()
            .await
            .map_err(|e| format!("无法通知陶瓦开启房主模式：{e}"))?;
        if !resp.status().is_success() {
            return Err(format!("开启房主模式失败（HTTP {}）", resp.status()));
        }
        self.poll_state().await
    }

    pub async fn start_guest(
        &self,
        room_code: &str,
        player: &str,
        prefer_mirror: bool,
    ) -> Result<TerracottaSnapshot, String> {
        let code = room_code.trim();
        if code.is_empty() {
            return Err("请输入联机码".into());
        }
        let port = self.ensure_running(prefer_mirror).await?;
        let client = make_local_client();
        let _ = client.get(format!("http://127.0.0.1:{port}/state/ide")).send().await;
        let mut url = format!(
            "http://127.0.0.1:{port}/state/guesting?room={}",
            url_encode(code)
        );
        if !player.trim().is_empty() {
            url.push_str("&player=");
            url.push_str(&url_encode(player.trim()));
        }
        let resp = client
            .get(&url)
            .send()
            .await
            .map_err(|e| format!("无法连接陶瓦核心加入房间：{e}"))?;
        if resp.status().as_u16() == 400 {
            return Err("联机码格式无效，请检查是否完整复制（例如 U/XXXX-XXXX-XXXX-XXXX）".into());
        }
        if !resp.status().is_success() {
            return Err(format!("加入联机房间失败（HTTP {}）", resp.status()));
        }
        self.poll_state().await
    }

    pub async fn poll_state(&self) -> Result<TerracottaSnapshot, String> {
        let port = {
            let mut g = self.inner.lock().map_err(|_| "状态锁异常")?;
            g.snapshot.installed = binary_path(&self.data_root).is_file();
            if let Some(ref mut rp) = g.proc {
                match rp.child.try_wait() {
                    Ok(None) => Some(rp.port),
                    _ => {
                        let _ = fs::remove_file(&rp.port_file);
                        g.proc = None;
                        g.snapshot.running = false;
                        g.snapshot.state = "idle".into();
                        g.snapshot.room = None;
                        g.snapshot.guest_url = None;
                        g.snapshot.profiles.clear();
                        None
                    }
                }
            } else {
                None
            }
        };

        let Some(port) = port else {
            return Ok(self.snapshot());
        };

        let client = make_local_client();
        let resp = match client.get(format!("http://127.0.0.1:{port}/state")).send().await {
            Ok(r) => r,
            Err(_) => {
                return Ok(self.snapshot());
            }
        };
        let raw: Value = resp
            .json()
            .await
            .map_err(|e| format!("解析陶瓦状态失败：{e}"))?;

        let parsed = parse_terracotta_state_json(&raw);
        let mut g = self.inner.lock().map_err(|_| "状态锁异常")?;
        g.snapshot.installed = true;
        g.snapshot.running = true;
        g.snapshot.state = parsed.state;
        g.snapshot.room = parsed.room;
        g.snapshot.guest_url = parsed.guest_url;
        g.snapshot.difficulty = parsed.difficulty;
        g.snapshot.profiles = parsed.profiles;
        g.snapshot.error = parsed.error;
        Ok(g.snapshot.clone())
    }

    pub async fn stop(&self) -> Result<TerracottaSnapshot, String> {
        let port_opt = {
            let g = self.inner.lock().map_err(|_| "状态锁异常")?;
            g.proc.as_ref().map(|p| p.port)
        };
        if let Some(port) = port_opt {
            let client = make_local_client();
            let _ = client
                .get(format!("http://127.0.0.1:{port}/state/ide"))
                .send()
                .await;
            let _ = client
                .get(format!("http://127.0.0.1:{port}/panic?peaceful=true"))
                .send()
                .await;
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        self.kill_sync();
        Ok(self.snapshot())
    }

    pub fn kill_sync(&self) {
        if let Ok(mut g) = self.inner.lock() {
            if let Some(mut rp) = g.proc.take() {
                let _ = rp.child.kill();
                let _ = rp.child.wait();
                let _ = fs::remove_file(&rp.port_file);
            }
            g.snapshot.running = false;
            g.snapshot.state = "idle".into();
            g.snapshot.room = None;
            g.snapshot.guest_url = None;
            g.snapshot.difficulty = None;
            g.snapshot.profiles.clear();
            g.snapshot.error = None;
        }
    }
}

impl Drop for TerracottaManager {
    fn drop(&mut self) {
        if Arc::strong_count(&self.inner) == 1 {
            self.kill_sync();
        }
    }
}

fn make_local_client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(4))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

fn tools_dir(data_root: &Path) -> PathBuf {
    data_root.join("tools").join("terracotta")
}

pub fn binary_path(data_root: &Path) -> PathBuf {
    tools_dir(data_root).join(format!("terracotta-{TERRACOTTA_VERSION}.exe"))
}

#[allow(dead_code)]
pub fn is_terracotta_room_code(input: &str) -> bool {
    let s = input.trim();
    if s.is_empty() || s.contains(':') || s.contains('.') || s.contains(' ') {
        return false;
    }
    if s.starts_with("U/") || s.starts_with("u/") || s.starts_with("C/") || s.starts_with("c/") {
        return s.len() >= 10;
    }
    let parts: Vec<&str> = s.split('-').collect();
    parts.len() >= 4
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.len() <= 8 && p.chars().all(|c| c.is_ascii_alphanumeric()))
}

pub struct ParsedState {
    state: String,
    room: Option<String>,
    guest_url: Option<String>,
    difficulty: Option<String>,
    profiles: Vec<TerracottaProfile>,
    error: Option<String>,
}

fn map_exception_type(code: u64) -> String {
    match code {
        0 => "无法连接到房主，请确认房主仍在房间中或重试".into(),
        1 => "与房主的连接被重置，请尝试重新加入".into(),
        2 => "客机 EasyTier 组网进程异常退出，请检查安全软件是否拦截".into(),
        3 => "房主 EasyTier 组网进程异常退出，请检查安全软件是否拦截".into(),
        4 => "与本地 Minecraft 局域网端口通信中断".into(),
        5 => "房间协议校验失败，请确认双方陶瓦版本兼容".into(),
        other => format!("陶瓦联机出现异常（错误码 {other}）"),
    }
}

pub fn parse_terracotta_state_json(raw: &Value) -> ParsedState {
    let state = raw
        .get("state")
        .and_then(|v| v.as_str())
        .unwrap_or("waiting")
        .to_string();
    let room = raw
        .get("room")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(String::from);
    let guest_url = raw
        .get("url")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(String::from);
    let difficulty = raw
        .get("difficulty")
        .and_then(|v| v.as_str())
        .map(|d| match d {
            "EASIEST" => "极佳（P2P 直连）".into(),
            "SIMPLE" => "良好（P2P 直连）".into(),
            "MEDIUM" => "一般（穿透/中继）".into(),
            "TOUGH" => "较慢（公共中继）".into(),
            _ => "连接中".into(),
        });
    let profiles: Vec<TerracottaProfile> = raw
        .get("profiles")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let name = item.get("name").and_then(|v| v.as_str())?.to_string();
                    let kind = item
                        .get("kind")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let vendor = item
                        .get("vendor")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    Some(TerracottaProfile { name, kind, vendor })
                })
                .collect()
        })
        .unwrap_or_default();
    let error = if state == "exception" {
        let code = raw.get("type").and_then(|v| v.as_u64()).unwrap_or(99);
        Some(map_exception_type(code))
    } else {
        None
    };
    ParsedState {
        state,
        room,
        guest_url,
        difficulty,
        profiles,
        error,
    }
}

async fn download_and_extract_terracotta(
    tool_dir: &Path,
    prefer_mirror: bool,
    inner: &Arc<Mutex<Inner>>,
) -> Result<PathBuf, String> {
    fs::create_dir_all(tool_dir).map_err(|e| format!("无法创建工具目录：{e}"))?;
    let mut urls = vec![
        format!("https://gh-proxy.org/{TERRACOTTA_GITHUB_URL}"),
        format!("https://gh-proxy.com/{TERRACOTTA_GITHUB_URL}"),
        TERRACOTTA_GITHUB_URL.to_string(),
    ];
    if !prefer_mirror {
        let gh = urls.pop().unwrap();
        urls.insert(0, gh);
    }

    let archive_path = tool_dir.join(TERRACOTTA_ASSET);
    let client = make_http_client();
    let mut last_err = String::new();
    let mut downloaded = false;

    for url in &urls {
        let resp = match client
            .get(url)
            .timeout(Duration::from_secs(90))
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                last_err = format!("HTTP {}", r.status());
                continue;
            }
            Err(e) => {
                last_err = e.to_string();
                continue;
            }
        };
        let total = resp.content_length().unwrap_or(0);
        let tmp = tool_dir.join(format!("{TERRACOTTA_ASSET}.part"));
        let mut out = File::create(&tmp).map_err(|e| e.to_string())?;
        let mut received: u64 = 0;
        let mut stream_err = None;
        let mut resp = resp;
        while let Some(chunk_res) = resp.chunk().await.transpose() {
            match chunk_res {
                Ok(chunk) => {
                    if let Err(e) = out.write_all(&chunk) {
                        stream_err = Some(e.to_string());
                        break;
                    }
                    received += chunk.len() as u64;
                    if total > 0 {
                        let pct = ((received.saturating_mul(100) / total) as u32).min(99);
                        if let Ok(mut g) = inner.lock() {
                            g.snapshot.download_progress = Some(pct);
                        }
                    }
                }
                Err(e) => {
                    stream_err = Some(e.to_string());
                    break;
                }
            }
        }
        drop(out);
        if let Some(err) = stream_err {
            let _ = fs::remove_file(&tmp);
            last_err = err;
            continue;
        }
        if received < 512 * 1024 {
            let _ = fs::remove_file(&tmp);
            last_err = "下载的陶瓦压缩包不完整".into();
            continue;
        }
        let _ = fs::remove_file(&archive_path);
        fs::rename(&tmp, &archive_path).map_err(|e| e.to_string())?;
        downloaded = true;
        break;
    }

    if !downloaded {
        return Err(format!("下载陶瓦联机核心失败（{last_err}）"));
    }

    let exe_out = tool_dir.join(format!("terracotta-{TERRACOTTA_VERSION}.exe"));
    extract_exe_from_tar_gz(&archive_path, &exe_out)?;
    let _ = fs::remove_file(&archive_path);
    Ok(exe_out)
}

/// Pure-Rust minimal USTAR `.tar.gz` extractor that pulls the `*.exe` binary cleanly without extra crates.
pub fn extract_exe_from_tar_gz(tar_gz_path: &Path, out_exe: &Path) -> Result<(), String> {
    let f = File::open(tar_gz_path).map_err(|e| format!("无法打开压缩包：{e}"))?;
    let mut gz = GzDecoder::new(f);
    let mut header = [0u8; 512];

    loop {
        match gz.read_exact(&mut header) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(format!("读取 tar.gz 头失败：{e}")),
        }
        if header.iter().all(|&b| b == 0) {
            break;
        }
        let name_end = header[0..100].iter().position(|&b| b == 0).unwrap_or(100);
        let name = String::from_utf8_lossy(&header[0..name_end]).to_string();
        let size_str = String::from_utf8_lossy(&header[124..136])
            .trim_matches(|c: char| c == '\0' || c.is_ascii_whitespace())
            .to_string();
        let size = u64::from_str_radix(&size_str, 8).unwrap_or(0);
        let padded = (size + 511) & !511;

        if name.to_ascii_lowercase().ends_with(".exe") && size > 0 {
            let tmp = out_exe.with_extension("exe.tmp");
            let mut out = File::create(&tmp).map_err(|e| format!("写入程序失败：{e}"))?;
            let mut remaining = size;
            let mut buf = [0u8; 64 * 1024];
            while remaining > 0 {
                let to_read = (remaining as usize).min(buf.len());
                gz.read_exact(&mut buf[..to_read])
                    .map_err(|e| format!("解压陶瓦程序失败：{e}"))?;
                out.write_all(&buf[..to_read])
                    .map_err(|e| format!("写入陶瓦程序失败：{e}"))?;
                remaining -= to_read as u64;
            }
            drop(out);
            let _ = fs::remove_file(out_exe);
            fs::rename(&tmp, out_exe).map_err(|e| format!("落盘陶瓦程序失败：{e}"))?;
            return Ok(());
        } else if padded > 0 {
            let mut skip = padded;
            let mut sink = [0u8; 32 * 1024];
            while skip > 0 {
                let to_read = (skip as usize).min(sink.len());
                gz.read_exact(&mut sink[..to_read])
                    .map_err(|e| format!("跳过压缩包条目失败：{e}"))?;
                skip -= to_read as u64;
            }
        }
    }

    Err("压缩包中未找到 terracotta 可执行文件".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::GzEncoder;
    use flate2::Compression;

    #[test]
    fn detects_terracotta_room_codes_vs_server_addresses() {
        assert!(is_terracotta_room_code("U/ABCD-1234-EFGH-5678"));
        assert!(is_terracotta_room_code("C/1234-5678-90AB-CDEF"));
        assert!(is_terracotta_room_code("ABCD-1234-EFGH-5678"));
        assert!(!is_terracotta_room_code("192.168.1.10:25565"));
        assert!(!is_terracotta_room_code("play.hypixel.net"));
        assert!(!is_terracotta_room_code("localhost:25565"));
    }

    #[test]
    fn parses_terracotta_host_guest_and_exception_states() {
        let host = parse_terracotta_state_json(&serde_json::json!({
            "state": "host-ok",
            "room": "U/1111-2222-3333-4444",
            "profiles": [{ "name": "Steve", "kind": "HOST", "vendor": "PIZZA" }]
        }));
        assert_eq!(host.state, "host-ok");
        assert_eq!(host.room.as_deref(), Some("U/1111-2222-3333-4444"));
        assert_eq!(host.profiles.len(), 1);
        assert_eq!(host.profiles[0].name, "Steve");

        let guest = parse_terracotta_state_json(&serde_json::json!({
            "state": "guest-ok",
            "url": "127.0.0.1:45678",
            "profiles": []
        }));
        assert_eq!(guest.state, "guest-ok");
        assert_eq!(guest.guest_url.as_deref(), Some("127.0.0.1:45678"));

        let err = parse_terracotta_state_json(&serde_json::json!({
            "state": "exception",
            "type": 0
        }));
        assert_eq!(err.state, "exception");
        assert!(err.error.unwrap().contains("房主"));
    }

    #[test]
    fn extracts_exe_from_tar_gz_cleanly() {
        let tmp = std::env::temp_dir().join(format!("pizza-tc-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let tar_gz = tmp.join("pkg.tar.gz");
        let payload = b"MZ_FAKE_TERRACOTTA_BINARY_CONTENT";

        // Build minimal USTAR archive with one terracotta.exe entry
        let mut tar_bytes = Vec::new();
        let mut hdr = [0u8; 512];
        let fname = b"terracotta-0.4.2-windows-x86_64.exe";
        hdr[..fname.len()].copy_from_slice(fname);
        let size_oct = format!("{:011o}\0", payload.len());
        hdr[124..136].copy_from_slice(size_oct.as_bytes());
        hdr[156] = b'0';
        tar_bytes.extend_from_slice(&hdr);
        tar_bytes.extend_from_slice(payload);
        let pad = (512 - (payload.len() % 512)) % 512;
        tar_bytes.extend(std::iter::repeat(0u8).take(pad));
        tar_bytes.extend(std::iter::repeat(0u8).take(1024));

        {
            let f = File::create(&tar_gz).unwrap();
            let mut enc = GzEncoder::new(f, Compression::fast());
            enc.write_all(&tar_bytes).unwrap();
            enc.finish().unwrap();
        }

        let out = tmp.join("terracotta-0.4.2.exe");
        extract_exe_from_tar_gz(&tar_gz, &out).unwrap();
        assert_eq!(fs::read(&out).unwrap(), payload);

        let _ = fs::remove_dir_all(&tmp);
    }
}
