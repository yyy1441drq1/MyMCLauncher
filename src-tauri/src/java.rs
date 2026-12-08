use serde::Serialize;
use std::collections::HashSet;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

const CREATE_NO_WINDOW: u32 = 0x08000000;
const JAVA_CACHE_TTL: Duration = Duration::from_secs(90);

struct JavaCacheEntry {
    at: Instant,
    key: String,
    items: Vec<JavaEntry>,
}

fn java_cache() -> &'static Mutex<Option<JavaCacheEntry>> {
    static CACHE: OnceLock<Mutex<Option<JavaCacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

pub fn invalidate_java_cache() {
    if let Ok(mut g) = java_cache().lock() {
        *g = None;
    }
}

/// Select the best installed Java for a target Minecraft major version requirement:
/// 1) Exact major match (prefer 64-bit)
/// 2) Smallest compatible major >= required
/// 3) Highest available major as fallback
pub fn pick_java_for_major(entries: &[JavaEntry], required_major: Option<u32>) -> Option<&JavaEntry> {
    if entries.is_empty() {
        return None;
    }
    if let Some(req) = required_major {
        if let Some(exact) = entries
            .iter()
            .find(|e| e.major == req && e.arch != "x86")
            .or_else(|| entries.iter().find(|e| e.major == req))
        {
            return Some(exact);
        }
        if let Some(compat) = entries
            .iter()
            .filter(|e| e.major > req)
            .min_by_key(|e| (e.arch == "x86", e.major))
        {
            return Some(compat);
        }
    }
    entries
        .iter()
        .find(|e| e.arch != "x86")
        .or_else(|| entries.first())
}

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
    pub location: String,
    pub version: String,
    pub major: u32,
    pub arch: String,
    pub managed: bool,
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
    let path_str = exe.to_string_lossy().to_string();
    Ok(JavaEntry {
        location: path_str.clone(),
        path: path_str,
        version,
        major,
        arch: arch.to_string(),
        managed: false,
    })
}

fn should_skip_non_java_dir(name: &str) -> bool {
    let low = name.to_ascii_lowercase();
    matches!(
        low.as_str(),
        "edge"
            | "edgecore"
            | "edgeupdate"
            | "edgewebview"
            | "temp"
            | "office"
            | "visual studio"
            | "microsoft vs code"
            | "windowsapps"
            | "onedrive"
            | "teams"
    )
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
    for entry in entries.flatten().take(48) {
        if let Some(name) = entry.file_name().to_str() {
            if should_skip_non_java_dir(name) {
                continue;
            }
        }
        if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            collect_java_in_dir(&entry.path(), depth - 1, out);
        }
    }
}

pub fn list_java(extra_paths: &[String], data_root: &Path) -> Vec<JavaEntry> {
    let cache_key = format!("{}|{}", data_root.to_string_lossy(), extra_paths.join(";"));
    if let Ok(g) = java_cache().lock() {
        if let Some(ref entry) = *g {
            if entry.key == cache_key && entry.at.elapsed() < JAVA_CACHE_TTL {
                return entry.items.clone();
            }
        }
    }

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
    let mut unique_paths: Vec<String> = Vec::new();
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
        unique_paths.push(clean_str);
    }

    // Probe all discovered Java binaries in parallel instead of serially
    let managed_root = std::fs::canonicalize(data_root.join("java"))
        .unwrap_or_else(|_| data_root.join("java"))
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .to_ascii_lowercase();
    let managed_prefix = format!("{}\\", managed_root.trim_end_matches(['\\', '/']));
    let results_mutex = Mutex::new(Vec::<JavaEntry>::new());
    std::thread::scope(|scope| {
        for path in &unique_paths {
            let out_ref = &results_mutex;
            let m_prefix = &managed_prefix;
            scope.spawn(move || {
                if let Ok(mut info) = java_info(Path::new(path)) {
                    let norm = info.path.replace('/', "\\").to_ascii_lowercase();
                    info.managed = norm.starts_with(m_prefix);
                    if let Ok(mut g) = out_ref.lock() {
                        g.push(info);
                    }
                }
            });
        }
    });

    let mut results = results_mutex.into_inner().unwrap_or_default();
    results.sort_by(|a, b| b.major.cmp(&a.major).then_with(|| a.path.cmp(&b.path)));
    if let Ok(mut g) = java_cache().lock() {
        *g = Some(JavaCacheEntry {
            at: Instant::now(),
            key: cache_key,
            items: results.clone(),
        });
    }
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

    #[test]
    fn picks_matching_java_major_version() {
        let items = vec![
            JavaEntry { path: "jdk25".into(), location: "jdk25".into(), version: "25.0.3".into(), major: 25, arch: "x64".into(), managed: false },
            JavaEntry { path: "jdk21".into(), location: "jdk21".into(), version: "21.0.7".into(), major: 21, arch: "x64".into(), managed: true },
            JavaEntry { path: "jdk17".into(), location: "jdk17".into(), version: "17.0.15".into(), major: 17, arch: "x64".into(), managed: false },
        ];
        assert_eq!(pick_java_for_major(&items, Some(17)).unwrap().path, "jdk17");
        assert_eq!(pick_java_for_major(&items, Some(21)).unwrap().path, "jdk21");
        assert_eq!(pick_java_for_major(&items, Some(18)).unwrap().path, "jdk21");
        assert_eq!(pick_java_for_major(&items, None).unwrap().path, "jdk25");
    }
}
