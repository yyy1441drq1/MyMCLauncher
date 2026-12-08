use crate::content::add_dir_to_zip;
use crate::download::atomic_rename;
use serde_json::{json, Value};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::UdpSocket;
use std::path::Path;
use std::time::UNIX_EPOCH;

pub fn append_launcher_log(data_root: &Path, message: &str) {
    let log_dir = data_root.join("logs");
    let _ = fs::create_dir_all(&log_dir);
    let log_file = log_dir.join("launcher.log");
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&log_file) {
        let ts = chrono::Utc::now().to_rfc3339();
        let _ = writeln!(f, "[{ts}] {message}");
    }
}

pub fn read_tail(path: &Path, max_bytes: u64) -> Result<String, String> {
    let mut f = File::open(path).map_err(|e| format!("无法读取日志文件: {e}"))?;
    let len = f.metadata().map_err(|e| e.to_string())?.len();
    let start = len.saturating_sub(max_bytes);
    f.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    f.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&buf).to_string())
}

pub fn launcher_log_view(data_root: &Path) -> Value {
    let log_file = data_root.join("logs").join("launcher.log");
    if !log_file.is_file() {
        return json!({ "log": "", "path": log_file.to_string_lossy() });
    }
    let tail = read_tail(&log_file, 65536).unwrap_or_default();
    let lines: Vec<&str> = tail.lines().collect();
    let start = lines.len().saturating_sub(200);
    json!({
        "log": lines[start..].join("\n"),
        "path": log_file.to_string_lossy(),
    })
}

pub fn analyze_crash_text(crash_tail: &str, game_tail: &str, has_crash_file: bool) -> &'static str {
    let combined = format!("{crash_tail}\n{game_tail}");
    let lower = combined.to_lowercase();

    if lower.contains("unsupportedclassversionerror")
        || lower.contains("class file version ")
        || lower.contains("requires java ")
    {
        return "游戏需要其他 Java 版本。请在版本设置或启动设置中检查 Java。";
    }
    if lower.contains("outofmemoryerror")
        || lower.contains("could not reserve enough space")
        || lower.contains("java heap space")
    {
        return "游戏可用内存不足或 Java 无法分配设定的内存，建议调大内存分配。";
    }
    if lower.contains("glfw error")
        || lower.contains("pixel format not accelerated")
        || lower.contains("failed to create window")
        || lower.contains("exception_access_violation")
        || lower.contains("ig75icd64")
        || lower.contains("nvoglv64")
        || lower.contains("atio6axx")
    {
        return "图形驱动、OpenGL 初始化失败或本地库崩溃，请尝试更新显卡驱动。";
    }
    if lower.contains("incompatible mods")
        || lower.contains("mod resolution encountered")
        || lower.contains("missing or unsupported mandatory dependencies")
        || lower.contains("modloadingexception")
        || lower.contains("could not find required mod")
    {
        return "检测到 Mod 版本冲突或必需前置依赖缺失。";
    }
    if lower.contains("mixinapplyerror")
        || lower.contains("mixintransformererror")
        || lower.contains("nosuchmethoderror")
        || lower.contains("noclassdeffounderror")
        || lower.contains("classnotfoundexception")
    {
        return "检测到 Mod / Mixin 注入冲突或与当前游戏/加载器版本不兼容。";
    }
    if lower.contains("address already in use") {
        return "监听端口已被其他程序占用。";
    }

    let tail_window = if game_tail.len() > 4000 {
        &game_tail[game_tail.len() - 4000..]
    } else {
        game_tail
    };
    let clean_exit = !has_crash_file
        && game_tail.contains("Stopping!")
        && !(tail_window.contains("ERROR")
            || tail_window.contains("FATAL")
            || tail_window.contains("CRASH")
            || tail_window.contains("Exception"));
    if clean_exit {
        "最近一次运行已正常退出，未检测到崩溃特征。"
    } else {
        "未识别出常见故障，请检查下方日志尾部。"
    }
}

pub fn crash_report(data_root: &Path, instance_id: &str, game_dir: &Path) -> Value {
    let game_log_path = data_root
        .join("logs")
        .join(format!("game-{instance_id}.log"));
    let crash_dir = game_dir.join("crash-reports");

    let mut latest_crash: Option<(u64, std::path::PathBuf)> = None;
    if let Ok(entries) = fs::read_dir(&crash_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if name.starts_with("crash-") && name.ends_with(".txt") {
                if let Ok(meta) = entry.metadata() {
                    if meta.is_file() {
                        let mtime = meta
                            .modified()
                            .ok()
                            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                            .map(|d| d.as_millis() as u64)
                            .unwrap_or(0);
                        if latest_crash.as_ref().map(|(t, _)| mtime > *t).unwrap_or(true) {
                            latest_crash = Some((mtime, entry.path()));
                        }
                    }
                }
            }
        }
    }

    let has_game_log = game_log_path.is_file();
    if !has_game_log && latest_crash.is_none() {
        return json!({ "finding": "此实例还没有启动日志或崩溃报告。", "log": "", "hasGameLog": false });
    }

    let game_tail = if has_game_log {
        read_tail(&game_log_path, 65536).unwrap_or_default()
    } else {
        String::new()
    };
    let crash_tail = latest_crash
        .as_ref()
        .and_then(|(_, p)| read_tail(p, 65536).ok())
        .unwrap_or_default();

    let finding = analyze_crash_text(&crash_tail, &game_tail, latest_crash.is_some());
    let primary_text = if let Some((_, ref crash_path)) = latest_crash {
        let fname = crash_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("crash.txt");
        let head: String = crash_tail.lines().take(120).collect::<Vec<_>>().join("\n");
        if !game_tail.is_empty() {
            let glines: Vec<&str> = game_tail.lines().collect();
            let gstart = glines.len().saturating_sub(80);
            format!(
                "=== 最新崩溃报告：{fname} ===\n{head}\n\n=== 游戏运行日志（尾部）===\n{}",
                glines[gstart..].join("\n")
            )
        } else {
            format!("=== 最新崩溃报告：{fname} ===\n{head}")
        }
    } else {
        let glines: Vec<&str> = game_tail.lines().collect();
        let gstart = glines.len().saturating_sub(150);
        glines[gstart..].join("\n")
    };

    json!({
        "finding": finding,
        "log": primary_text,
        "hasGameLog": has_game_log,
    })
}

fn dir_bytes(path: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return 0;
    };
    if meta.is_file() {
        return meta.len();
    }
    if !meta.is_dir() {
        return 0;
    }
    let mut total = 0u64;
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            total = total.saturating_add(dir_bytes(&entry.path()));
        }
    }
    total
}

pub fn clear_cache(data_root: &Path) -> u64 {
    let cache = data_root.join("cache");
    let targets = [
        data_root.join("versions.json"),
        cache.join("versions.json"),
        cache.join("news.json"),
        cache.join("packs"),
        cache.join("pack-files"),
        cache.join("project-icons"),
        cache.join("resource-files"),
        cache.join("java"),
    ];
    let mut cleared = 0u64;
    for t in targets {
        if !t.exists() {
            continue;
        }
        let sz = dir_bytes(&t);
        let ok = if t.is_dir() {
            fs::remove_dir_all(&t).is_ok()
        } else {
            fs::remove_file(&t).is_ok()
        };
        if ok {
            cleared = cleared.saturating_add(sz);
        }
    }
    cleared
}

pub fn backup_saves(game_dir: &Path, output_zip: &Path) -> Result<(), String> {
    let saves = game_dir.join("saves");
    let has_entries = fs::read_dir(&saves)
        .map(|mut it| it.next().is_some())
        .unwrap_or(false);
    if !has_entries {
        return Err("此实例还没有存档".into());
    }
    let tmp = output_zip.with_extension("zip.tmp");
    let file = File::create(&tmp).map_err(|e| format!("创建备份文件失败: {e}"))?;
    let mut writer = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    add_dir_to_zip(&mut writer, &saves, "saves", options)?;
    writer.finish().map_err(|e| format!("完成压缩失败: {e}"))?;
    atomic_rename(&tmp, output_zip)
}

pub fn trash_path(target: &Path) -> Result<(), String> {
    if !target.exists() {
        return Ok(());
    }
    #[cfg(windows)]
    {
        use base64::Engine;
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let escaped = target.to_string_lossy().replace('\'', "''");
        let is_dir = target.is_dir();
        let script = if is_dir {
            format!(
                "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory('{escaped}', 'OnlyErrorDialogs', 'SendToRecycleBin')"
            )
        } else {
            format!(
                "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('{escaped}', 'OnlyErrorDialogs', 'SendToRecycleBin')"
            )
        };
        let utf16: Vec<u8> = script
            .encode_utf16()
            .flat_map(|c| c.to_le_bytes())
            .collect();
        let encoded = base64::engine::general_purpose::STANDARD.encode(utf16);
        let ok = std::process::Command::new("powershell.exe")
            .creation_flags(CREATE_NO_WINDOW)
            .args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &encoded])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if ok && !target.exists() {
            return Ok(());
        }
    }
    if target.is_dir() {
        fs::remove_dir_all(target).map_err(|e| format!("删除目录失败: {e}"))
    } else {
        fs::remove_file(target).map_err(|e| format!("删除文件失败: {e}"))
    }
}

fn collect_local_ipv4s() -> Vec<String> {
    let mut local = Vec::new();
    // Primary active route IPv4 first
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("8.8.8.8:80").is_ok() {
            if let Ok(addr) = sock.local_addr() {
                let ip = addr.ip().to_string();
                if !ip.starts_with("127.") {
                    local.push(ip);
                }
            }
        }
    }
    // Also probe additional private LAN interfaces via `ipconfig` on Windows
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        if let Ok(out) = std::process::Command::new("ipconfig")
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines() {
                if !line.contains("IPv4") {
                    continue;
                }
                if let Some((_, rhs)) = line.rsplit_once(':') {
                    let candidate = rhs.trim().trim_end_matches("(Preferred)").trim();
                    if let Ok(v4) = candidate.parse::<std::net::Ipv4Addr>() {
                        if !v4.is_loopback() && !v4.is_link_local() {
                            let s = v4.to_string();
                            if !local.contains(&s) {
                                local.push(s);
                            }
                        }
                    }
                }
            }
        }
    }
    local
}

pub fn room_info(running_hosts: Vec<(String, u16)>) -> Value {
    let local = collect_local_ipv4s();
    let host: Vec<Value> = running_hosts
        .into_iter()
        .map(|(instance, port)| json!({ "instance": instance, "port": port }))
        .collect();
    json!({ "local": local, "host": host })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnoses_common_minecraft_crash_patterns() {
        assert!(analyze_crash_text("java.lang.OutOfMemoryError: Java heap space", "", true)
            .contains("内存"));
        assert!(
            analyze_crash_text("UnsupportedClassVersionError: class file version 65.0", "", true)
                .contains("Java")
        );
        assert!(
            analyze_crash_text("net.fabricmc.loader.impl.FormattedException: Incompatible mods", "", true)
                .contains("Mod")
        );
        assert!(analyze_crash_text("", "[main/INFO]: Stopping!", false).contains("正常退出"));
    }
}
