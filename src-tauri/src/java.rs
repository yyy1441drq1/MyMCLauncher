use serde::Serialize;
use std::collections::HashSet;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryInfo {
    pub total: u64,
    pub available: u64,
    pub limit: u64,
    pub recommended: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JavaEntry {
    pub path: String,
    pub version: String,
    pub major: u32,
    pub arch: String,
}

pub fn system_memory_mib() -> (u64, u64) {
    unsafe {
        let mut status: MEMORYSTATUSEX = std::mem::zeroed();
        status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if GlobalMemoryStatusEx(&mut status) != 0 {
            let mib = 1024 * 1024;
            return (status.ullTotalPhys / mib, status.ullAvailPhys / mib);
        }
    }
    (16384, 8192)
}

pub fn memory_info(modded: bool) -> MemoryInfo {
    let (total, available) = system_memory_mib();
    let limit = ((total.saturating_sub(1024)) / 1024).clamp(1, 128);
    let rec_target = if modded { 6144 } else { 3072 };
    let avail_cap = (available * 3) / 4;
    let total_cap = total.saturating_sub(1024).max(512);
    let ceiling = rec_target.min(total_cap).min(avail_cap);
    let recommended = ((ceiling / 256) * 256).max(512);
    MemoryInfo {
        total,
        available,
        limit,
        recommended,
    }
}

pub fn parse_java_major(version_str: &str) -> u32 {
    let cleaned = version_str.trim().trim_matches('"');
    let mut parts = cleaned.split(['.', '-', '_', '+']);
    let first = parts.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
    if first == 1 {
        parts.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(8)
    } else {
        first
    }
}

pub fn java_info(exe: &Path) -> Result<JavaEntry, String> {
    if !exe.is_file() {
        return Err(format!("找不到 Java 可执行文件：{}", exe.display()));
    }
    let output = Command::new(exe)
        .arg("-version")
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("无法执行 Java（{}）", e))?;
    let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stderr),
        String::from_utf8_lossy(&output.stdout)
    );
    let version = text
        .split('"')
        .nth(1)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "无法识别 Java 版本输出".to_string())?
        .to_string();
    let major = parse_java_major(&version);
    if major == 0 {
        return Err("无法解析 Java 主版本号".into());
    }
    let arch = if text.contains("64-Bit") || text.contains("aarch64") {
        if text.contains("aarch64") { "arm64" } else { "x64" }
    } else {
        "x86"
    };
    Ok(JavaEntry {
        path: exe.to_string_lossy().to_string(),
        version,
        major,
        arch: arch.to_string(),
    })
}

fn collect_java_in_dir(base: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth == 0 || !base.is_dir() {
        return;
    }
    let bin_java = base.join("bin").join("java.exe");
    if bin_java.is_file() {
        out.push(bin_java);
        return;
    }
    let Ok(entries) = std::fs::read_dir(base) else {
        return;
    };
    for entry in entries.flatten().take(40) {
        if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            collect_java_in_dir(&entry.path(), depth - 1, out);
        }
    }
}

pub fn list_java(extra_paths: &[String], data_root: &Path) -> Vec<JavaEntry> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    for p in extra_paths {
        let t = p.trim();
        if !t.is_empty() {
            candidates.push(PathBuf::from(t));
        }
    }
    if let Ok(java_home) = std::env::var("JAVA_HOME") {
        if !java_home.trim().is_empty() {
            candidates.push(PathBuf::from(java_home.trim()).join("bin").join("java.exe"));
        }
    }
    if let Ok(path_env) = std::env::var("PATH") {
        for segment in path_env.split(';') {
            let p = PathBuf::from(segment.trim()).join("java.exe");
            if p.is_file() {
                candidates.push(p);
            }
        }
    }

    let roots = [
        data_root.join("java"),
        PathBuf::from(r"C:\Program Files\Java"),
        PathBuf::from(r"C:\Program Files\Eclipse Adoptium"),
        PathBuf::from(r"C:\Program Files\Microsoft"),
        PathBuf::from(r"C:\Program Files\Zulu"),
        PathBuf::from(r"C:\Program Files\BellSoft"),
        PathBuf::from(r"C:\Program Files\AdoptOpenJDK"),
        PathBuf::from(std::env::var("APPDATA").unwrap_or_default()).join(".minecraft").join("runtime"),
    ];
    for r in roots {
        collect_java_in_dir(&r, 3, &mut candidates);
    }

    let mut seen = HashSet::new();
    let mut results = Vec::new();
    for c in candidates {
        let canon = std::fs::canonicalize(&c).unwrap_or(c);
        let key = canon.to_string_lossy().to_ascii_lowercase();
        if !seen.insert(key) {
            continue;
        }
        // Strip \\?\ prefix from canonicalize on Windows for clean display paths
        let clean_str = canon
            .to_string_lossy()
            .trim_start_matches(r"\\?\")
            .to_string();
        if let Ok(info) = java_info(Path::new(&clean_str)) {
            results.push(info);
        }
    }
    results.sort_by(|a, b| b.major.cmp(&a.major).then_with(|| a.path.cmp(&b.path)));
    results
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_legacy_and_modern_java_versions() {
        assert_eq!(parse_java_major("1.8.0_412"), 8);
        assert_eq!(parse_java_major("17.0.11"), 17);
        assert_eq!(parse_java_major("21.0.5+11-LTS"), 21);
    }

    #[test]
    fn memory_info_is_sane() {
        let info = memory_info(false);
        assert!(info.total >= 512);
        assert!(info.recommended >= 512);
        assert!(info.limit >= 1);
    }
}
