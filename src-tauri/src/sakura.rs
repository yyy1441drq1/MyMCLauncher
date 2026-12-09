use crate::accounts::{dpapi_seal, dpapi_unseal};
use crate::download::make_http_client;
use md5::{Digest as Md5Digest, Md5};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};

const API_BASE: &str = "https://api.natfrp.com/v4";
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const MAX_LOG_LINES: usize = 40;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SakuraUser {
    pub id: i64,
    pub name: String,
    pub group_name: String,
    pub group_level: i64,
    pub speed: String,
    pub tunnels_limit: i64,
    pub realname: i64,
    pub traffic_used: u64,
    pub traffic_remain: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub banned: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SakuraNode {
    pub id: i64,
    pub name: String,
    pub host: String,
    pub description: String,
    pub vip: i64,
    pub flag: i64,
    pub allow_create: bool,
    pub allow_game: bool,
    pub mainland: bool,
    pub offline: bool,
    pub load: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SakuraTunnel {
    pub id: i64,
    pub name: String,
    pub tunnel_type: String,
    pub node_id: i64,
    pub node_name: String,
    pub node_host: String,
    pub local_ip: String,
    pub local_port: u16,
    pub remote: String,
    pub remote_address: String,
    pub online: bool,
    pub status: i64,
    pub status_reason: String,
    pub note: String,
    pub extra: String,
    pub mc_auto_detect: bool,
    pub lock_edit: bool,
    pub lock_delete: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SakuraSnapshot {
    pub installed: bool,
    pub frpc_version: String,
    pub has_token: bool,
    pub downloading: bool,
    pub download_progress: Option<u32>,
    /// idle | downloading | starting | running | error
    pub state: String,
    pub running: bool,
    pub active_tunnel_id: Option<i64>,
    pub active_tunnel_name: Option<String>,
    pub active_node_name: Option<String>,
    pub local_port: Option<u16>,
    pub public_address: Option<String>,
    pub user: Option<SakuraUser>,
    pub tunnels: Vec<SakuraTunnel>,
    pub nodes: Vec<SakuraNode>,
    pub logs: Vec<String>,
    pub error: Option<String>,
}

impl Default for SakuraSnapshot {
    fn default() -> Self {
        Self {
            installed: false,
            frpc_version: String::new(),
            has_token: false,
            downloading: false,
            download_progress: None,
            state: "idle".into(),
            running: false,
            active_tunnel_id: None,
            active_tunnel_name: None,
            active_node_name: None,
            local_port: None,
            public_address: None,
            user: None,
            tunnels: Vec::new(),
            nodes: Vec::new(),
            logs: Vec::new(),
            error: None,
        }
    }
}

struct Inner {
    child: Option<Child>,
    snapshot: SakuraSnapshot,
}

#[derive(Clone)]
pub struct SakuraManager {
    inner: Arc<Mutex<Inner>>,
    data_root: PathBuf,
}

impl SakuraManager {
    pub fn new(data_root: PathBuf) -> Self {
        let installed = binary_path(&data_root).is_file();
        let frpc_version = read_installed_version(&data_root);
        let has_token = load_token(&data_root).is_some();
        let mut snap = SakuraSnapshot::default();
        snap.installed = installed;
        snap.frpc_version = frpc_version;
        snap.has_token = has_token;
        Self {
            inner: Arc::new(Mutex::new(Inner {
                child: None,
                snapshot: snap,
            })),
            data_root,
        }
    }

    pub fn snapshot(&self) -> SakuraSnapshot {
        let installed = binary_path(&self.data_root).is_file();
        let frpc_version = read_installed_version(&self.data_root);
        let has_token = load_token(&self.data_root).is_some();
        let mut g = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return SakuraSnapshot::default(),
        };
        g.snapshot.installed = installed;
        if !frpc_version.is_empty() {
            g.snapshot.frpc_version = frpc_version;
        }
        g.snapshot.has_token = has_token;

        // Check if child exited unexpectedly
        let mut exited_code: Option<Option<i32>> = None;
        if let Some(child) = g.child.as_mut() {
            if let Ok(Some(status)) = child.try_wait() {
                exited_code = Some(status.code());
            }
        }
        if let Some(code) = exited_code {
            g.child = None;
            g.snapshot.running = false;
            if g.snapshot.state == "running" || g.snapshot.state == "starting" {
                g.snapshot.state = "error".into();
                if g.snapshot.error.is_none() {
                    let hint = last_error_from_logs(&g.snapshot.logs).unwrap_or_else(|| {
                        match code {
                            Some(c) => format!("樱花穿透客户端意外退出（退出码 {c}）"),
                            None => "樱花穿透客户端已停止".into(),
                        }
                    });
                    g.snapshot.error = Some(hint);
                }
            }
        }
        g.snapshot.clone()
    }

    pub fn stop_sync(&self) {
        if let Ok(mut g) = self.inner.lock() {
            if let Some(mut child) = g.child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
            g.snapshot.running = false;
            g.snapshot.state = "idle".into();
            g.snapshot.active_tunnel_id = None;
            g.snapshot.active_tunnel_name = None;
            g.snapshot.active_node_name = None;
            g.snapshot.local_port = None;
            g.snapshot.public_address = None;
            g.snapshot.error = None;
        }
    }

    /// Save token (DPAPI-sealed) and verify it against SakuraFrp v4 API, loading user/nodes/tunnels.
    pub async fn login(&self, raw_token: &str) -> Result<SakuraSnapshot, String> {
        let token = raw_token.trim();
        if token.is_empty() {
            return Err("请输入 SakuraFrp 访问密钥（Token）".into());
        }
        if token.len() < 12 || token.chars().any(|c| c.is_whitespace()) {
            return Err("访问密钥格式不正确，请在樱花面板「用户信息」页复制完整的访问密钥".into());
        }

        let (user, nodes, tunnels) = fetch_account_bundle(token).await?;
        save_token(&self.data_root, token)?;

        if let Ok(mut g) = self.inner.lock() {
            g.snapshot.has_token = true;
            g.snapshot.user = Some(user);
            g.snapshot.nodes = nodes;
            g.snapshot.tunnels = tunnels;
            g.snapshot.error = None;
        }
        Ok(self.snapshot())
    }

    /// Clear saved token and stop any running tunnel.
    pub fn logout(&self) -> SakuraSnapshot {
        self.stop_sync();
        clear_token(&self.data_root);
        if let Ok(mut g) = self.inner.lock() {
            g.snapshot.has_token = false;
            g.snapshot.user = None;
            g.snapshot.tunnels.clear();
            g.snapshot.nodes.clear();
            g.snapshot.logs.clear();
            g.snapshot.error = None;
        }
        self.snapshot()
    }

    /// Refresh user info, nodes, and tunnels using saved token.
    pub async fn refresh_account(&self) -> Result<SakuraSnapshot, String> {
        let Some(token) = load_token(&self.data_root) else {
            return Ok(self.snapshot());
        };
        match fetch_account_bundle(&token).await {
            Ok((user, nodes, tunnels)) => {
                if let Ok(mut g) = self.inner.lock() {
                    g.snapshot.has_token = true;
                    g.snapshot.user = Some(user);
                    g.snapshot.nodes = nodes;
                    g.snapshot.tunnels = tunnels;
                    if g.snapshot.state != "error" {
                        g.snapshot.error = None;
                    }
                }
                Ok(self.snapshot())
            }
            Err(e) => {
                if let Ok(mut g) = self.inner.lock() {
                    g.snapshot.error = Some(e.clone());
                }
                Err(e)
            }
        }
    }

    /// Create a new TCP tunnel on the chosen node for Minecraft multiplayer.
    pub async fn create_tunnel(
        &self,
        node_id: i64,
        name: &str,
        local_port: u16,
    ) -> Result<SakuraSnapshot, String> {
        let token = load_token(&self.data_root).ok_or("请先绑定 SakuraFrp 访问密钥")?;
        if node_id <= 0 {
            return Err("请选择有效的穿透节点".into());
        }
        if local_port == 0 {
            return Err("本地端口必须在 1 ~ 65535 之间".into());
        }
        let clean_name = sanitize_tunnel_name(name);
        let client = make_http_client();
        let resp = client
            .post(format!("{API_BASE}/tunnels"))
            .bearer_auth(&token)
            .json(&json!({
                "name": clean_name,
                "type": "tcp",
                "node": node_id,
                "local_ip": "127.0.0.1",
                "local_port": local_port,
                "extra": "minecraft_detect = enabled",
                "note": "PIZZA Launcher MC 联机"
            }))
            .send()
            .await
            .map_err(|e| format!("创建隧道请求失败: {e}"))?;
        let status = resp.status();
        let body: Value = resp
            .json()
            .await
            .unwrap_or_else(|_| json!({ "msg": format!("HTTP {}", status.as_u16()) }));
        if !status.is_success() {
            return Err(extract_api_error(&body, status.as_u16()));
        }
        self.refresh_account().await
    }

    /// Delete a tunnel by ID.
    pub async fn delete_tunnel(&self, tunnel_id: i64) -> Result<SakuraSnapshot, String> {
        let token = load_token(&self.data_root).ok_or("请先绑定 SakuraFrp 访问密钥")?;
        let is_active = self
            .inner
            .lock()
            .ok()
            .and_then(|g| g.snapshot.active_tunnel_id)
            == Some(tunnel_id);
        if is_active {
            self.stop_sync();
        }
        let client = make_http_client();
        let resp = client
            .post(format!("{API_BASE}/tunnel/delete"))
            .bearer_auth(&token)
            .json(&json!({ "ids": tunnel_id.to_string() }))
            .send()
            .await
            .map_err(|e| format!("删除隧道请求失败: {e}"))?;
        let status = resp.status();
        let body: Value = resp
            .json()
            .await
            .unwrap_or_else(|_| json!({ "msg": format!("HTTP {}", status.as_u16()) }));
        if !status.is_success() {
            return Err(extract_api_error(&body, status.as_u16()));
        }
        self.refresh_account().await
    }

    /// Ensure official SakuraFrp Windows amd64 `frpc.exe` exists locally (with size & MD5 check).
    pub async fn ensure_frpc_installed(&self) -> Result<PathBuf, String> {
        let exe = binary_path(&self.data_root);
        let valid_binary = fs::metadata(&exe)
            .map(|m| m.is_file() && m.len() > 1_000_000)
            .unwrap_or(false);
        if valid_binary {
            if let Ok(mut g) = self.inner.lock() {
                g.snapshot.installed = true;
            }
            return Ok(exe);
        }
        if exe.exists() {
            let _ = fs::remove_file(&exe);
        }

        {
            let mut g = self.inner.lock().map_err(|_| "状态锁异常")?;
            if g.snapshot.downloading {
                return Err("正在下载樱花穿透核心，请稍候".into());
            }
            g.snapshot.downloading = true;
            g.snapshot.download_progress = Some(0);
            g.snapshot.state = "downloading".into();
            g.snapshot.error = None;
        }

        let res = self.download_frpc_inner().await;
        if let Ok(mut g) = self.inner.lock() {
            g.snapshot.downloading = false;
            match &res {
                Ok(_) => {
                    g.snapshot.installed = true;
                    g.snapshot.download_progress = Some(100);
                    g.snapshot.frpc_version = read_installed_version(&self.data_root);
                    if g.snapshot.state == "downloading" {
                        g.snapshot.state = "idle".into();
                    }
                }
                Err(err) => {
                    g.snapshot.download_progress = None;
                    g.snapshot.state = "error".into();
                    g.snapshot.error = Some(err.clone());
                }
            }
        }
        res
    }

    async fn download_frpc_inner(&self) -> Result<PathBuf, String> {
        let client = make_http_client();
        let info: Value = client
            .get(format!("{API_BASE}/system/clients"))
            .send()
            .await
            .map_err(|e| format!("获取樱花客户端版本信息失败: {e}"))?
            .error_for_status()
            .map_err(|e| format!("樱花客户端接口异常: {e}"))?
            .json()
            .await
            .map_err(|e| format!("解析樱花客户端信息失败: {e}"))?;

        let frpc_obj = info
            .get("frpc")
            .ok_or("樱花客户端列表缺少 frpc 字段")?;
        let ver = frpc_obj
            .get("ver")
            .and_then(|v| v.as_str())
            .unwrap_or("sakura")
            .to_string();
        let arch = frpc_obj
            .get("archs")
            .and_then(|a| a.get("windows_amd64"))
            .ok_or("找不到 Windows x64 版樱花 frpc 下载地址")?;
        let url = arch
            .get("url")
            .and_then(|v| v.as_str())
            .ok_or("樱花 frpc 下载链接缺失")?;
        let expected_md5 = arch
            .get("hash")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_lowercase());
        let expected_size = arch.get("size").and_then(|v| v.as_u64()).unwrap_or(0);

        let dir = tool_dir(&self.data_root);
        fs::create_dir_all(&dir).map_err(|e| format!("创建樱花工具目录失败: {e}"))?;
        let exe = binary_path(&self.data_root);
        let tmp = dir.join("frpc.exe.part");

        let mut resp = client
            .get(url)
            .send()
            .await
            .map_err(|e| format!("下载樱花 frpc 失败: {e}"))?
            .error_for_status()
            .map_err(|e| format!("下载樱花 frpc 响应异常: {e}"))?;

        let total = resp.content_length().unwrap_or(expected_size);
        let mut out = File::create(&tmp).map_err(|e| format!("创建临时文件失败: {e}"))?;
        let mut downloaded = 0u64;
        let mut hasher = Md5::new();

        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| {
                let _ = fs::remove_file(&tmp);
                format!("读取樱花 frpc 数据流失败: {e}")
            })?
        {
            out.write_all(&chunk).map_err(|e| {
                let _ = fs::remove_file(&tmp);
                format!("写入樱花 frpc 失败: {e}")
            })?;
            hasher.update(&chunk);
            downloaded += chunk.len() as u64;
            if total > 0 {
                let pct = ((downloaded.saturating_mul(100) / total) as u32).min(99);
                if let Ok(mut g) = self.inner.lock() {
                    g.snapshot.download_progress = Some(pct);
                }
            }
        }
        out.flush().map_err(|e| format!("刷写樱花 frpc 失败: {e}"))?;
        drop(out);

        if total > 0 && downloaded < total {
            let _ = fs::remove_file(&tmp);
            return Err(format!("下载樱花 frpc 提前中断（{downloaded}/{total} 字节）"));
        }
        if let Some(expect) = expected_md5.filter(|s| s.len() == 32) {
            let actual = hex::encode(hasher.finalize());
            if actual != expect {
                let _ = fs::remove_file(&tmp);
                return Err(format!("樱花 frpc 校验失败（MD5 不匹配）"));
            }
        }

        let _ = fs::remove_file(&exe);
        fs::rename(&tmp, &exe).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            format!("落盘樱花 frpc 失败: {e}")
        })?;
        let _ = fs::write(dir.join("version.txt"), &ver);
        Ok(exe)
    }

    /// Start a SakuraFrp tunnel for the given local Minecraft port (syncing local_port on server if changed).
    pub async fn start_tunnel(
        &self,
        tunnel_id: i64,
        local_port: Option<u16>,
    ) -> Result<SakuraSnapshot, String> {
        let token = load_token(&self.data_root).ok_or("请先绑定 SakuraFrp 访问密钥")?;
        if tunnel_id <= 0 {
            return Err("请选择要启动的隧道".into());
        }

        // Stop any existing tunnel first
        self.stop_sync();

        // Ensure tunnels list is loaded so we know tunnel details
        let existing_tunnel = self
            .inner
            .lock()
            .ok()
            .and_then(|g| g.snapshot.tunnels.iter().find(|t| t.id == tunnel_id).cloned());
        let mut tunnel = match existing_tunnel {
            Some(t) => t,
            None => {
                let _ = self.refresh_account().await?;
                self.inner
                    .lock()
                    .ok()
                    .and_then(|g| g.snapshot.tunnels.iter().find(|t| t.id == tunnel_id).cloned())
                    .ok_or("找不到指定的隧道，请刷新隧道列表")?
            }
        };

        if tunnel.status == 2 {
            return Err(if tunnel.status_reason.is_empty() {
                "该隧道已被封禁，无法启动".into()
            } else {
                format!("该隧道已被封禁：{}", tunnel.status_reason)
            });
        }

        // If a target local port is explicitly provided and differs from the tunnel's configured port,
        // sync via /v4/tunnel/edit (unless the tunnel is locked for editing), preserving existing note/extra.
        let effective_port = local_port.filter(|&p| p > 0).unwrap_or(tunnel.local_port);
        if effective_port > 0 && effective_port != tunnel.local_port && !tunnel.lock_edit {
            let client = make_http_client();
            let mut payload = serde_json::Map::new();
            payload.insert("id".into(), json!(tunnel.id));
            payload.insert("local_ip".into(), json!("127.0.0.1"));
            payload.insert("local_port".into(), json!(effective_port));
            if !tunnel.note.is_empty() {
                payload.insert("note".into(), json!(tunnel.note));
            }
            if !tunnel.extra.is_empty() {
                payload.insert("extra".into(), json!(tunnel.extra));
            }
            let resp = client
                .post(format!("{API_BASE}/tunnel/edit"))
                .bearer_auth(&token)
                .json(&Value::Object(payload))
                .send()
                .await
                .map_err(|e| format!("更新隧道本地端口失败: {e}"))?;
            let status = resp.status();
            if !status.is_success() {
                let body: Value = resp
                    .json()
                    .await
                    .unwrap_or_else(|_| json!({ "msg": format!("HTTP {}", status.as_u16()) }));
                return Err(format!(
                    "同步隧道本地端口失败：{}",
                    extract_api_error(&body, status.as_u16())
                ));
            }
            tunnel.local_port = effective_port;
            if let Ok(mut g) = self.inner.lock() {
                if let Some(it) = g.snapshot.tunnels.iter_mut().find(|t| t.id == tunnel.id) {
                    it.local_port = effective_port;
                }
            }
        }

        let exe = self.ensure_frpc_installed().await?;
        let fallback_addr = if !tunnel.remote_address.is_empty() {
            Some(tunnel.remote_address.clone())
        } else {
            None
        };

        {
            let mut g = self.inner.lock().map_err(|_| "状态锁异常")?;
            g.snapshot.state = "starting".into();
            g.snapshot.running = true;
            g.snapshot.active_tunnel_id = Some(tunnel.id);
            g.snapshot.active_tunnel_name = Some(tunnel.name.clone());
            g.snapshot.active_node_name = Some(tunnel.node_name.clone());
            g.snapshot.local_port = Some(tunnel.local_port);
            g.snapshot.public_address = None;
            g.snapshot.error = None;
            g.snapshot.logs.clear();
        }

        // Pass credentials via NATFRP_TOKEN / NATFRP_TARGET env vars (never exposed in cmdline!),
        // disable ANSI color & startup update check, and bind lifetime to launcher PID via --watch.
        let mut cmd = Command::new(&exe);
        cmd.arg("-n")
            .arg("--disable_log_color")
            .arg("--watch")
            .arg(std::process::id().to_string())
            .env("NATFRP_TOKEN", &token)
            .env("NATFRP_TARGET", tunnel.id.to_string())
            .current_dir(tool_dir(&self.data_root))
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd.spawn().map_err(|e| {
            if let Ok(mut g) = self.inner.lock() {
                g.snapshot.running = false;
                g.snapshot.state = "error".into();
                g.snapshot.error = Some(format!("启动樱花 frpc 失败: {e}"));
            }
            format!("启动樱花 frpc 失败: {e}")
        })?;

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        {
            let mut g = self.inner.lock().map_err(|_| "状态锁异常")?;
            g.child = Some(child);
        }

        if let Some(out) = stdout {
            spawn_log_reader(Arc::clone(&self.inner), out, fallback_addr.clone(), tunnel.id);
        }
        if let Some(err) = stderr {
            spawn_log_reader(Arc::clone(&self.inner), err, fallback_addr, tunnel.id);
        }

        // Brief settle wait so immediate startup failures (invalid token / bad config) surface right away
        tokio::time::sleep(std::time::Duration::from_millis(180)).await;
        Ok(self.snapshot())
    }
}

fn spawn_log_reader<R: Read + Send + 'static>(
    inner: Arc<Mutex<Inner>>,
    reader: R,
    fallback_addr: Option<String>,
    tunnel_id: i64,
) {
    std::thread::spawn(move || {
        let mut buf = BufReader::new(reader);
        let mut line = String::new();
        loop {
            line.clear();
            match buf.read_line(&mut line) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let clean = strip_ansi(line.trim());
                    if clean.is_empty() {
                        continue;
                    }
                    if let Ok(mut g) = inner.lock() {
                        if g.snapshot.active_tunnel_id != Some(tunnel_id) {
                            break;
                        }
                        if g.snapshot.logs.len() >= MAX_LOG_LINES {
                            g.snapshot.logs.remove(0);
                        }
                        g.snapshot.logs.push(clean.clone());

                        if let Some(addr) = parse_frpc_connect_address(&clean) {
                            g.snapshot.public_address = Some(addr);
                            g.snapshot.state = "running".into();
                            g.snapshot.error = None;
                        } else if is_frpc_proxy_started(&clean) {
                            if g.snapshot.public_address.is_none() {
                                g.snapshot.public_address = fallback_addr.clone();
                            }
                            g.snapshot.state = "running".into();
                            g.snapshot.error = None;
                        } else if let Some(err_msg) = parse_frpc_error(&clean) {
                            g.snapshot.error = Some(err_msg);
                        } else if g.snapshot.state == "error"
                            && g.snapshot
                                .error
                                .as_deref()
                                .map(|e| e.contains("意外退出"))
                                .unwrap_or(true)
                        {
                            // Replace generic exit-code error with frpc's actual stdout message
                            g.snapshot.error = Some(clean);
                        }
                    }
                }
            }
        }
    });
}

fn tool_dir(data_root: &Path) -> PathBuf {
    data_root.join("tools").join("sakura")
}

fn binary_path(data_root: &Path) -> PathBuf {
    tool_dir(data_root).join("frpc.exe")
}

fn token_path(data_root: &Path) -> PathBuf {
    tool_dir(data_root).join("token.dpapi")
}

fn read_installed_version(data_root: &Path) -> String {
    fs::read_to_string(tool_dir(data_root).join("version.txt"))
        .ok()
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

fn save_token(data_root: &Path, token: &str) -> Result<(), String> {
    let dir = tool_dir(data_root);
    fs::create_dir_all(&dir).map_err(|e| format!("创建樱花目录失败: {e}"))?;
    let sealed = dpapi_seal(token.as_bytes())?;
    fs::write(token_path(data_root), sealed).map_err(|e| format!("保存访问密钥失败: {e}"))
}

fn load_token(data_root: &Path) -> Option<String> {
    let encoded = fs::read_to_string(token_path(data_root)).ok()?;
    let bytes = dpapi_unseal(encoded.trim()).ok()?;
    let s = String::from_utf8(bytes).ok()?;
    let trimmed = s.trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

fn clear_token(data_root: &Path) {
    let _ = fs::remove_file(token_path(data_root));
}

fn extract_api_error(body: &Value, status: u16) -> String {
    if let Some(msg) = body.get("msg").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
        return msg.to_string();
    }
    if let Some(msg) = body
        .get("message")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    {
        return msg.to_string();
    }
    match status {
        401 | 403 => "访问密钥无效或已过期，请重新填写".into(),
        429 => "请求过于频繁，请稍后再试".into(),
        _ => format!("SakuraFrp 接口返回错误（HTTP {status}）"),
    }
}

async fn fetch_account_bundle(
    token: &str,
) -> Result<(SakuraUser, Vec<SakuraNode>, Vec<SakuraTunnel>), String> {
    let client = make_http_client();

    let (user_res, nodes_res, stats_res, tunnels_res) = tokio::join!(
        client.get(format!("{API_BASE}/user/info")).bearer_auth(token).send(),
        client.get(format!("{API_BASE}/nodes")).bearer_auth(token).send(),
        client.get(format!("{API_BASE}/node/stats")).bearer_auth(token).send(),
        client.get(format!("{API_BASE}/tunnels")).bearer_auth(token).send(),
    );

    // 1. User info (required to validate token)
    let user_resp = user_res.map_err(|e| format!("连接 SakuraFrp 失败: {e}"))?;
    let user_status = user_resp.status();
    let user_json: Value = user_resp
        .json()
        .await
        .map_err(|e| format!("解析用户信息失败: {e}"))?;
    if !user_status.is_success() {
        return Err(extract_api_error(&user_json, user_status.as_u16()));
    }
    let user = parse_user_info(&user_json)?;

    // 2. Node load map (optional best-effort)
    let mut load_map: HashMap<i64, (bool, f64)> = HashMap::new();
    if let Ok(sr) = stats_res {
        if sr.status().is_success() {
            if let Ok(sv) = sr.json::<Value>().await {
                if let Some(arr) = sv.get("nodes").and_then(|v| v.as_array()) {
                    for row in arr {
                        if let Some(id) = row.get("id").and_then(|v| v.as_i64()) {
                            let online = row.get("online").and_then(|v| v.as_i64()).unwrap_or(0) >= 0;
                            let load = row.get("load").and_then(|v| v.as_f64()).unwrap_or(0.0);
                            load_map.insert(id, (online, load));
                        }
                    }
                }
            }
        }
    }

    // 3. Nodes map
    let mut nodes: Vec<SakuraNode> = Vec::new();
    let mut node_lookup: HashMap<i64, (String, String)> = HashMap::new();
    if let Ok(nr) = nodes_res {
        if nr.status().is_success() {
            if let Ok(nv) = nr.json::<Value>().await {
                nodes = parse_nodes(&nv, &load_map);
                for n in &nodes {
                    node_lookup.insert(n.id, (n.name.clone(), n.host.clone()));
                }
            }
        }
    }

    // 4. Tunnels list (propagate explicit API errors instead of silently showing empty list)
    let tunnels_resp = tunnels_res.map_err(|e| format!("获取隧道列表失败: {e}"))?;
    let tunnels_status = tunnels_resp.status();
    let tunnels_json: Value = tunnels_resp
        .json()
        .await
        .map_err(|e| format!("解析隧道列表失败: {e}"))?;
    if !tunnels_status.is_success() {
        return Err(extract_api_error(&tunnels_json, tunnels_status.as_u16()));
    }
    let tunnels = parse_tunnels(&tunnels_json, &node_lookup);

    Ok((user, nodes, tunnels))
}

fn json_i64(v: Option<&Value>) -> Option<i64> {
    let v = v?;
    v.as_i64()
        .or_else(|| v.as_u64().and_then(|u| i64::try_from(u).ok()))
        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
}

fn json_u64(v: Option<&Value>) -> Option<u64> {
    let v = v?;
    v.as_u64()
        .or_else(|| v.as_i64().and_then(|i| u64::try_from(i).ok()))
        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
}

fn parse_user_info(v: &Value) -> Result<SakuraUser, String> {
    let id = json_i64(v.get("id")).ok_or("用户信息格式无效")?;
    let name = v
        .get("name")
        .and_then(|x| x.as_str())
        .unwrap_or("Sakura 用户")
        .to_string();
    if let Some(ban) = v.get("ban").and_then(|x| x.as_object()) {
        let title = ban
            .get("title")
            .and_then(|x| x.as_str())
            .unwrap_or("账户已冻结");
        let reason = ban.get("reason").and_then(|x| x.as_str()).unwrap_or("");
        return Ok(SakuraUser {
            id,
            name,
            group_name: "已冻结".into(),
            group_level: 0,
            speed: String::new(),
            tunnels_limit: 0,
            realname: 0,
            traffic_used: 0,
            traffic_remain: 0,
            banned: Some(if reason.is_empty() {
                title.to_string()
            } else {
                format!("{title}：{reason}")
            }),
        });
    }
    let group_name = v
        .get("group")
        .and_then(|g| g.get("name"))
        .and_then(|x| x.as_str())
        .unwrap_or("普通用户")
        .to_string();
    let group_level = json_i64(v.get("group").and_then(|g| g.get("level"))).unwrap_or(0);
    let speed = v
        .get("speed")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let tunnels_limit = json_i64(v.get("tunnels")).unwrap_or(0);
    let realname = json_i64(v.get("realname")).unwrap_or(0);
    let traffic_arr = v.get("traffic").and_then(|x| x.as_array());
    let traffic_used = json_u64(traffic_arr.and_then(|a| a.first())).unwrap_or(0);
    let traffic_remain = json_u64(traffic_arr.and_then(|a| a.get(1))).unwrap_or(0);

    Ok(SakuraUser {
        id,
        name,
        group_name,
        group_level,
        speed,
        tunnels_limit,
        realname,
        traffic_used,
        traffic_remain,
        banned: None,
    })
}

fn parse_nodes(v: &Value, load_map: &HashMap<i64, (bool, f64)>) -> Vec<SakuraNode> {
    let Some(obj) = v.as_object() else {
        return Vec::new();
    };
    let mut list = Vec::with_capacity(obj.len());
    for (key, row) in obj {
        let Ok(id) = key.parse::<i64>() else {
            continue;
        };
        let name = row
            .get("name")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        let host = row
            .get("host")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        let description = row
            .get("description")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        let vip = json_i64(row.get("vip")).unwrap_or(0);
        let flag = json_i64(row.get("flag")).unwrap_or(0);
        let flag_offline = (flag & (1 << 9)) != 0;
        let (stats_online, load) = load_map.get(&id).copied().unwrap_or((!flag_offline, 0.0));
        let offline = flag_offline || !stats_online;
        let allow_create = (flag & (1 << 2)) != 0 && !offline;
        let mainland = (flag & (1 << 3)) != 0;
        let allow_game = (flag & (1 << 11)) != 0 || name.contains("多线");

        list.push(SakuraNode {
            id,
            name,
            host,
            description,
            vip,
            flag,
            allow_create,
            allow_game,
            mainland,
            offline,
            load,
        });
    }
    // Sort: creatable first, online first, mainland first, lower vip first, lower load first
    list.sort_by(|a, b| {
        b.allow_create
            .cmp(&a.allow_create)
            .then(a.offline.cmp(&b.offline))
            .then(b.mainland.cmp(&a.mainland))
            .then(a.vip.cmp(&b.vip))
            .then(a.load.total_cmp(&b.load))
            .then(a.id.cmp(&b.id))
    });
    list
}

fn parse_tunnels(v: &Value, node_lookup: &HashMap<i64, (String, String)>) -> Vec<SakuraTunnel> {
    let Some(arr) = v.as_array() else {
        return Vec::new();
    };
    let mut list = Vec::with_capacity(arr.len());
    for row in arr {
        let Some(id) = json_i64(row.get("id")) else {
            continue;
        };
        let tunnel_type = row
            .get("type")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_lowercase();
        let node_id = json_i64(row.get("node")).unwrap_or(0);
        let (node_name, node_host) = node_lookup
            .get(&node_id)
            .cloned()
            .unwrap_or_else(|| (format!("节点 #{node_id}"), String::new()));
        let remote = match row.get("remote") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Number(n)) => n.to_string(),
            _ => String::new(),
        };
        let remote_address = if !node_host.is_empty() && !remote.is_empty() {
            if remote.chars().all(|c| c.is_ascii_digit()) {
                format!("{node_host}:{remote}")
            } else {
                remote.clone()
            }
        } else {
            remote.clone()
        };
        let local_port = json_u64(row.get("local_port")).unwrap_or(25565) as u16;
        let extra = row
            .get("extra")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        let extra_lower = extra.to_lowercase();
        let mc_disabled = extra_lower.contains("minecraft_detect") && extra_lower.contains("disabled");
        let mc_explicit = extra_lower.contains("minecraft_detect") && extra_lower.contains("enabled");
        let mc_auto_detect = tunnel_type == "tcp" && !mc_disabled && (mc_explicit || local_port == 25565);
        let locks = row.get("locks");
        let lock_edit = locks
            .and_then(|l| l.get("edit"))
            .and_then(|x| x.as_bool())
            .unwrap_or(false);
        let lock_delete = locks
            .and_then(|l| l.get("delete"))
            .and_then(|x| x.as_bool())
            .unwrap_or(false);

        list.push(SakuraTunnel {
            id,
            name: row
                .get("name")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string(),
            tunnel_type,
            node_id,
            node_name,
            node_host,
            local_ip: row
                .get("local_ip")
                .and_then(|x| x.as_str())
                .unwrap_or("127.0.0.1")
                .to_string(),
            local_port,
            remote,
            remote_address,
            online: row.get("online").and_then(|x| x.as_bool()).unwrap_or(false),
            status: json_i64(row.get("status")).unwrap_or(0),
            status_reason: row
                .get("status_reason")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string(),
            note: row
                .get("note")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string(),
            extra,
            mc_auto_detect,
            lock_edit,
            lock_delete,
        });
    }
    // Put TCP tunnels first (usable for Minecraft Java Edition), then newest ID first
    list.sort_by(|a, b| {
        let a_tcp = a.tunnel_type == "tcp";
        let b_tcp = b.tunnel_type == "tcp";
        b_tcp.cmp(&a_tcp).then(b.id.cmp(&a.id))
    });
    list
}

fn sanitize_tunnel_name(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(24)
        .collect();
    if cleaned.len() >= 3 {
        cleaned
    } else {
        let suffix = &uuid::Uuid::new_v4().simple().to_string()[..6];
        format!("pizza-mc-{suffix}")
    }
}

pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' && chars.peek() == Some(&'[') {
            chars.next();
            for c in chars.by_ref() {
                if ('@'..='~').contains(&c) {
                    break;
                }
            }
            continue;
        }
        out.push(ch);
    }
    out
}

pub fn parse_frpc_connect_address(line: &str) -> Option<String> {
    let start = line.find(">>")?;
    let after = &line[start + 2..];
    let end = after.find("<<")?;
    let addr = after[..end].trim();
    if addr.is_empty() || addr.contains(' ') {
        return None;
    }
    Some(addr.to_string())
}

fn is_frpc_proxy_started(line: &str) -> bool {
    line.contains("start proxy success") || line.contains("隧道启动成功")
}

pub fn parse_frpc_error(line: &str) -> Option<String> {
    let lower = line.to_lowercase();
    if lower.contains("already in use") || lower.contains("proxy conflict") || line.contains("重复开启")
    {
        return Some("该隧道已在其他设备或进程中在线，请先关闭旧进程或换一条隧道".into());
    }
    if lower.contains("invalid token")
        || line.contains("访问密钥输入有误")
        || (line.contains("访问密钥") && line.contains("无效"))
    {
        return Some("SakuraFrp 访问密钥无效，请重新绑定".into());
    }
    if line.contains("实名认证") || line.contains("未实名") {
        return Some(format!("需要完成实名认证：{line}"));
    }
    if line.contains("隧道不存在") || line.contains("没有找到隧道") {
        return Some("隧道不存在或已被删除，请刷新隧道列表".into());
    }
    if line.contains("流量不足") || (lower.contains("traffic") && lower.contains("limit")) {
        return Some("SakuraFrp 账户剩余流量不足，请前往面板签到或补充流量".into());
    }
    if lower.contains("login to server failed") || line.contains("登录服务器失败") {
        return Some(format!("连接樱花节点失败：{line}"));
    }
    if line.contains(" [E] ") || line.contains(" [F] ") || line.starts_with("E/") || line.starts_with("F/") {
        return Some(line.to_string());
    }
    None
}

fn last_error_from_logs(logs: &[String]) -> Option<String> {
    for line in logs.iter().rev() {
        if let Some(err) = parse_frpc_error(line) {
            return Some(err);
        }
    }
    logs.iter().rev().find(|l| !l.trim().is_empty()).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_ansi_and_extracts_sakura_connect_address() {
        let raw = "\x1b[32m2026/12/09 13:55:01 [I] [proxy] 使用 >>frp-bar.com:25432<< 连接你的隧道\x1b[0m";
        let clean = strip_ansi(raw);
        assert_eq!(
            parse_frpc_connect_address(&clean).as_deref(),
            Some("frp-bar.com:25432")
        );

        let en = "Your pizza-mc proxy is available now. Use >> cn-hb-plc-1.natfrp.cloud:51234 << to connect.";
        assert_eq!(
            parse_frpc_connect_address(en).as_deref(),
            Some("cn-hb-plc-1.natfrp.cloud:51234")
        );
    }

    #[test]
    fn parses_sakura_nodes_and_tunnels_correctly() {
        let nodes_json = json!({
            "10": {
                "name": "湖北十堰电信",
                "host": "cn-hb-sy-1.natfrp.cloud",
                "description": "电信节点",
                "vip": 0,
                "flag": (1 << 2) | (1 << 3)
            },
            "20": {
                "name": "离线节点",
                "host": "off.natfrp.cloud",
                "description": "",
                "vip": 0,
                "flag": (1 << 9)
            },
            "30": {
                "name": "香港多线",
                "host": "hk-1.natfrp.cloud",
                "description": "公开游戏允许",
                "vip": 1,
                "flag": (1 << 2) | (1 << 11)
            }
        });
        let mut loads = HashMap::new();
        loads.insert(10, (true, 22.5));
        loads.insert(30, (true, 10.0));
        let nodes = parse_nodes(&nodes_json, &loads);
        assert_eq!(nodes.len(), 3);
        assert_eq!(nodes[0].id, 10);
        assert!(nodes[0].allow_create && nodes[0].mainland && !nodes[0].offline);
        assert!(nodes[1].allow_game);
        assert!(nodes[2].offline && !nodes[2].allow_create);

        let mut lookup = HashMap::new();
        for n in &nodes {
            lookup.insert(n.id, (n.name.clone(), n.host.clone()));
        }
        let tunnels_json = json!([
            {
                "id": 1001,
                "name": "web",
                "type": "http",
                "node": 10,
                "online": false,
                "status": 0,
                "status_reason": "",
                "note": "",
                "extra": "",
                "remote": "demo.example.com",
                "local_ip": "127.0.0.1",
                "local_port": 80,
                "export": ""
            },
            {
                "id": 1002,
                "name": "mc-lan",
                "type": "tcp",
                "node": 10,
                "online": false,
                "status": 0,
                "status_reason": "",
                "note": "PIZZA",
                "extra": "",
                "remote": "45678",
                "local_ip": "127.0.0.1",
                "local_port": 25565,
                "export": ""
            }
        ]);
        let tunnels = parse_tunnels(&tunnels_json, &lookup);
        assert_eq!(tunnels[0].id, 1002);
        assert_eq!(tunnels[0].remote_address, "cn-hb-sy-1.natfrp.cloud:45678");
        assert_eq!(tunnels[1].id, 1001);
    }

    #[test]
    fn detects_conflict_and_token_errors() {
        assert!(parse_frpc_error("[E] start error: proxy name [x] is already in use").is_some());
        assert!(parse_frpc_error("当前隧道已在线, 请勿重复开启").is_some());
        assert!(parse_frpc_error("访问密钥输入有误, 请尝试直接复制").is_some());
        assert!(parse_frpc_error("[I] login to server success").is_none());
    }

    #[test]
    fn parses_string_numbers_and_mc_auto_detect() {
        let user_json = json!({
            "id": "10",
            "name": "DemoUser",
            "speed": "10 Mbps",
            "tunnels": "5",
            "realname": "1",
            "group": { "name": "普通用户", "level": "0", "expires": 0 },
            "traffic": ["1024", "10737418240"]
        });
        let u = parse_user_info(&user_json).unwrap();
        assert_eq!(u.id, 10);
        assert_eq!(u.tunnels_limit, 5);
        assert_eq!(u.realname, 1);
        assert_eq!(u.group_level, 0);
        assert_eq!(u.traffic_remain, 10737418240);

        let tunnels_json = json!([
            {
                "id": "2001",
                "name": "auto-mc",
                "type": "tcp",
                "node": "10",
                "online": false,
                "status": "0",
                "status_reason": "",
                "note": "",
                "extra": "minecraft_detect = enabled",
                "remote": "40001",
                "local_ip": "127.0.0.1",
                "local_port": "51234",
                "locks": { "edit": true, "delete": true, "migrate": false }
            }
        ]);
        let list = parse_tunnels(&tunnels_json, &HashMap::new());
        assert_eq!(list.len(), 1);
        assert!(list[0].mc_auto_detect);
        assert!(list[0].lock_edit);
        assert!(list[0].lock_delete);
    }
}
