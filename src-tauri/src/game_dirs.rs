use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

const MAX_ROOTS_PER_PARENT: usize = 200;
const MAX_VERSIONS_PER_ROOT: usize = 500;
const ISOLATED_MARKERS: &[&str] = &["mods", "saves", "config", "resourcepacks", "shaderpacks"];
const ROOT_MARKERS: &[&str] = &[
    "launcher_profiles.json",
    "options.txt",
    "servers.dat",
    "PCL.ini",
    "saves",
    "mods",
    "logs",
    "crash-reports",
    "resourcepacks",
    "screenshots",
    "profiles.json",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisteredGameDir {
    pub id: String,
    pub path: String,
    pub label: String,
    #[serde(default)]
    pub added_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameDirSummary {
    pub id: String,
    pub path: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub kind: String,
    pub shared: bool,
    pub count: usize,
    pub roots: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameDirHint {
    pub path: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub count: usize,
    #[serde(default)]
    pub roots: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedInstance {
    pub version_id: String,
    pub name: String,
    pub version: String,
    pub loader: String,
    pub loader_version: String,
    pub isolated: bool,
    pub root_dir: String,
    pub game_dir: String,
}

#[derive(Debug, Clone)]
pub struct DetectedGameDir {
    pub kind: &'static str,
    pub roots: Vec<PathBuf>,
}

pub fn path_key(p: &str) -> String {
    p.trim_end_matches(['\\', '/'])
        .replace('\\', "/")
        .to_ascii_lowercase()
}

pub fn dir_id_for(folder: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(path_key(folder).as_bytes());
    let digest = hex::encode(hasher.finalize());
    format!("gd-{}", &digest[..10])
}

fn is_dir(p: &Path) -> bool {
    fs::metadata(p).map(|m| m.is_dir()).unwrap_or(false)
}

fn exists_any(dir: &Path, names: &[&str]) -> bool {
    names.iter().any(|name| dir.join(name).exists())
}

fn child_directories(dir: &Path, limit: usize) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with('.') {
            continue;
        }
        if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            out.push(entry.path());
            if out.len() >= limit {
                break;
            }
        }
    }
    out
}

pub fn is_minecraft_root(dir: &Path, strict: bool) -> bool {
    if !is_dir(&dir.join("versions")) {
        return false;
    }
    if strict {
        exists_any(dir, ROOT_MARKERS)
    } else {
        true
    }
}

pub fn detect_game_dir(dir: &Path) -> Option<DetectedGameDir> {
    if is_minecraft_root(dir, false) {
        return Some(DetectedGameDir {
            kind: "root",
            roots: vec![dir.to_path_buf()],
        });
    }
    let mut roots = Vec::new();
    let beside = dir.join(".minecraft");
    if is_minecraft_root(&beside, false) {
        roots.push(beside);
    }
    for child in child_directories(dir, MAX_ROOTS_PER_PARENT) {
        if is_minecraft_root(&child, true) {
            roots.push(child);
        } else {
            let nested_dot = child.join(".minecraft");
            if is_minecraft_root(&nested_dot, true) {
                roots.push(nested_dot);
            } else {
                let nested_plain = child.join("minecraft");
                if is_minecraft_root(&nested_plain, true) {
                    roots.push(nested_plain);
                }
            }
        }
    }
    if roots.is_empty() {
        None
    } else {
        Some(DetectedGameDir {
            kind: "parent",
            roots,
        })
    }
}

fn read_version_profile(folder: &Path) -> Option<Value> {
    let base = folder.file_name()?.to_string_lossy().to_string();
    let preferred = folder.join(format!("{base}.json"));
    let target = if preferred.is_file() {
        preferred
    } else {
        let entries = fs::read_dir(folder).ok()?;
        entries
            .flatten()
            .map(|e| e.path())
            .find(|p| p.extension().and_then(|e| e.to_str()) == Some("json") && p.is_file())?
    };
    let text = fs::read_to_string(target).ok()?;
    let val: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    val.is_object().then_some(val)
}

fn library_names(profile: &Value) -> Vec<String> {
    profile
        .get("libraries")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|lib| {
                    if let Some(s) = lib.as_str() {
                        Some(s.to_string())
                    } else {
                        lib.get("name").and_then(|n| n.as_str()).map(|s| s.to_string())
                    }
                })
                .collect()
        })
        .unwrap_or_default()
}

fn detect_loader(profile: &Value, mc_version: &str) -> (String, String) {
    let names = library_names(profile);
    let main = profile
        .get("mainClass")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let strip_mc_prefix = |ver: &str| -> String {
        let prefix = format!("{mc_version}-");
        if !mc_version.is_empty() && ver.starts_with(&prefix) {
            ver[prefix.len()..].to_string()
        } else {
            ver.to_string()
        }
    };

    for name in &names {
        if let Some(rest) = name.strip_prefix("net.fabricmc:fabric-loader:") {
            return ("fabric".into(), rest.to_string());
        }
        if let Some(rest) = name.strip_prefix("org.quiltmc:quilt-loader:") {
            return ("quilt".into(), rest.to_string());
        }
        if let Some(rest) = name.strip_prefix("net.neoforged:neoforge:") {
            return ("neoforge".into(), strip_mc_prefix(rest));
        }
        if let Some(rest) = name.strip_prefix("net.minecraftforge:forge:") {
            return ("forge".into(), strip_mc_prefix(rest));
        }
        if let Some(rest) = name.strip_prefix("optifine:OptiFine:") {
            return ("optifine".into(), strip_mc_prefix(rest));
        }
    }

    if main.contains("fabricmc.loader") {
        return ("fabric".into(), String::new());
    }
    if main.contains("quiltmc.loader") {
        return ("quilt".into(), String::new());
    }
    if names.iter().any(|n| n.starts_with("net.neoforged:")) {
        return ("neoforge".into(), String::new());
    }
    if names.iter().any(|n| n.starts_with("net.minecraftforge")) {
        return ("forge".into(), String::new());
    }
    if main.contains("bootstraplauncher") || main.contains("modlauncher") {
        let is_neo = names.iter().any(|n| n.starts_with("net.neoforged"));
        return (if is_neo { "neoforge" } else { "forge" }.into(), String::new());
    }
    ("vanilla".into(), String::new())
}

pub fn scan_root(dir: &Path) -> Vec<ScannedInstance> {
    let versions_dir = dir.join("versions");
    let folders = child_directories(&versions_dir, MAX_VERSIONS_PER_ROOT);
    let mut profiles: HashMap<String, Value> = HashMap::new();

    for folder in folders {
        if folder.join(".pclignore").exists() {
            continue;
        }
        if let Some(profile) = read_version_profile(&folder) {
            if let Some(id) = folder.file_name().and_then(|n| n.to_str()) {
                profiles.insert(id.to_string(), profile);
            }
        }
    }

    let parents: HashSet<String> = profiles
        .values()
        .filter_map(|p| p.get("inheritsFrom").and_then(|v| v.as_str()).map(String::from))
        .collect();

    let mut instances = Vec::new();
    for version_id in profiles.keys() {
        if parents.contains(version_id) {
            continue;
        }
        let mut chain: Vec<&Value> = Vec::new();
        let mut cursor = Some(version_id.as_str());
        for _ in 0..8 {
            let Some(cid) = cursor else { break };
            let Some(prof) = profiles.get(cid) else { break };
            chain.push(prof);
            cursor = prof.get("inheritsFrom").and_then(|v| v.as_str());
        }
        if chain.is_empty() {
            continue;
        }
        let base = chain[chain.len() - 1];
        let version = chain
            .iter()
            .filter_map(|p| p.get("clientVersion").and_then(|v| v.as_str()))
            .find(|s| !s.is_empty())
            .or_else(|| base.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()))
            .or_else(|| base.get("jar").and_then(|v| v.as_str()).filter(|s| !s.is_empty()))
            .unwrap_or(version_id)
            .to_string();

        let mut loader = ("vanilla".to_string(), String::new());
        for part in &chain {
            let detected = detect_loader(part, &version);
            if detected.0 != "vanilla" {
                loader = detected;
                break;
            }
        }

        let ver_folder = versions_dir.join(version_id);
        let isolated = exists_any(&ver_folder, ISOLATED_MARKERS);
        let game_dir = if isolated {
            ver_folder.to_string_lossy().to_string()
        } else {
            dir.to_string_lossy().to_string()
        };

        instances.push(ScannedInstance {
            version_id: version_id.clone(),
            name: version_id.clone(),
            version,
            loader: loader.0,
            loader_version: loader.1,
            isolated,
            root_dir: dir.to_string_lossy().to_string(),
            game_dir,
        });
    }

    instances.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    instances
}

pub fn count_versions(root: &Path) -> usize {
    child_directories(&root.join("versions"), MAX_VERSIONS_PER_ROOT).len()
}

pub fn root_uses_shared_data(dir: &Path) -> bool {
    exists_any(dir, ISOLATED_MARKERS)
}

pub fn probe_writable(dir: &Path) -> (bool, Option<String>) {
    let probe = dir.join(format!(".pizza-probe-{}", uuid::Uuid::new_v4()));
    match fs::write(&probe, b"probe") {
        Ok(()) => {
            let _ = fs::remove_file(&probe);
            (true, None)
        }
        Err(e) => {
            let _ = fs::remove_file(&probe);
            (false, Some(e.to_string()))
        }
    }
}

/// Parse Windows ShellLink (.lnk) binary format to extract LocalBasePath (Unicode or ANSI) with zero subprocesses.
pub fn resolve_lnk_target(lnk_path: &Path) -> Option<PathBuf> {
    let data = fs::read(lnk_path).ok()?;
    if data.len() < 76 {
        return None;
    }
    let header_size = u32::from_le_bytes(data[0..4].try_into().ok()?);
    if header_size != 0x4C {
        return None;
    }
    let flags = u32::from_le_bytes(data[20..24].try_into().ok()?);
    let mut off = 76usize;

    // Bit 0: HasLinkTargetIDList
    if (flags & 0x01) != 0 {
        if off + 2 > data.len() {
            return None;
        }
        let id_list_size = u16::from_le_bytes(data[off..off + 2].try_into().ok()?) as usize;
        off = off.checked_add(2 + id_list_size)?;
    }

    // Bit 1: HasLinkInfo
    if (flags & 0x02) != 0 && off + 28 <= data.len() {
        let li_size = u32::from_le_bytes(data[off..off + 4].try_into().ok()?) as usize;
        let li_header_size = u32::from_le_bytes(data[off + 4..off + 8].try_into().ok()?) as usize;
        let li_flags = u32::from_le_bytes(data[off + 8..off + 12].try_into().ok()?);
        let local_base_off = u32::from_le_bytes(data[off + 16..off + 20].try_into().ok()?) as usize;
        let li_end = off.saturating_add(li_size).min(data.len());

        // VolumeIDAndLocalBasePath flag (0x01)
        if (li_flags & 0x01) != 0 {
            // Prefer Unicode LocalBasePath when LinkInfoHeaderSize >= 0x24
            if li_header_size >= 0x24 && off + 32 <= li_end {
                let uni_off = u32::from_le_bytes(data[off + 28..off + 32].try_into().ok()?) as usize;
                if uni_off > 0 {
                    let start = off.saturating_add(uni_off);
                    if start < li_end {
                        let mut u16s = Vec::new();
                        let mut i = start;
                        while i + 1 < li_end {
                            let code = u16::from_le_bytes([data[i], data[i + 1]]);
                            if code == 0 {
                                break;
                            }
                            u16s.push(code);
                            i += 2;
                        }
                        if !u16s.is_empty() {
                            let s = String::from_utf16_lossy(&u16s);
                            let p = PathBuf::from(s.trim());
                            if p.is_absolute() {
                                return Some(p);
                            }
                        }
                    }
                }
            }
            if local_base_off > 0 {
                let start = off.saturating_add(local_base_off);
                if start < li_end {
                    let end = data[start..li_end]
                        .iter()
                        .position(|&b| b == 0)
                        .map(|p| start + p)
                        .unwrap_or(li_end);
                    let s = String::from_utf8_lossy(&data[start..end]);
                    let p = PathBuf::from(s.trim());
                    if p.is_absolute() {
                        return Some(p);
                    }
                }
            }
        }
    }
    None
}

fn read_hmcl_config_dirs(hmcl_json: &Path, base_dir: &Path) -> Vec<(PathBuf, String)> {
    let mut out = Vec::new();
    let Ok(raw) = fs::read_to_string(hmcl_json) else {
        return out;
    };
    let Ok(val) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) else {
        return out;
    };
    let Some(confs) = val.get("configurations").and_then(|v| v.as_object()) else {
        return out;
    };
    for (cfg_name, cfg) in confs {
        let Some(gd) = cfg.get("gameDir").and_then(|v| v.as_str()) else {
            continue;
        };
        let gd = gd.trim();
        if gd.is_empty() {
            continue;
        }
        let p = PathBuf::from(gd);
        let resolved = if p.is_absolute() {
            p
        } else {
            base_dir.join(p)
        };
        let label = if cfg_name.eq_ignore_ascii_case("default") || cfg_name.eq_ignore_ascii_case("global") {
            "HMCL".to_string()
        } else {
            format!("HMCL · {cfg_name}")
        };
        out.push((resolved, label));
    }
    out
}

fn collect_launcher_shortcut_and_config_candidates(home: &str, app_data: &str) -> Vec<(PathBuf, String)> {
    let mut out = Vec::new();
    let mut shortcut_dirs = Vec::new();
    if !home.is_empty() {
        shortcut_dirs.push(PathBuf::from(home).join("Desktop"));
        shortcut_dirs.push(PathBuf::from(home).join("OneDrive").join("Desktop"));
        shortcut_dirs.push(PathBuf::from(home).join("OneDrive").join("桌面"));
    }
    shortcut_dirs.push(PathBuf::from(r"C:\Users\Public\Desktop"));
    if !app_data.is_empty() {
        shortcut_dirs.push(
            PathBuf::from(app_data)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs"),
        );
    }

    for dir in shortcut_dirs {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if ext != "lnk" {
                continue;
            }
            let name = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();

            let matched: Option<(&str, &str)> = if name.contains("plain craft launcher")
                || name == "pcl"
                || name == "pcl2"
                || name.starts_with("pcl ")
                || name.starts_with("pcl2")
            {
                Some(("PCL2", ".minecraft"))
            } else if name.contains("hmcl") || name.contains("hello minecraft") {
                Some(("HMCL", ".minecraft"))
            } else if name.contains("bakaxl") {
                Some(("BakaXL", ".minecraft"))
            } else if name.contains("prism") && name.contains("launcher") {
                Some(("Prism Launcher", "instances"))
            } else if name.contains("multimc") {
                Some(("MultiMC", "instances"))
            } else if name.contains("atlauncher") {
                Some(("ATLauncher", "instances"))
            } else {
                None
            };

            let Some((label, sub)) = matched else {
                continue;
            };
            if let Some(target) = resolve_lnk_target(&path) {
                if let Some(parent) = target.parent() {
                    out.push((parent.join(sub), label.into()));
                    if label == "HMCL" {
                        out.extend(read_hmcl_config_dirs(&parent.join("hmcl.json"), parent));
                    }
                }
            }
        }
    }

    // Read HMCL user-level hmcl.json configs
    if !app_data.is_empty() {
        let hmcl_dir = PathBuf::from(app_data).join(".hmcl");
        out.extend(read_hmcl_config_dirs(&hmcl_dir.join("hmcl.json"), &hmcl_dir));
    }
    if !home.is_empty() {
        let hmcl_dir = PathBuf::from(home).join(".hmcl");
        out.extend(read_hmcl_config_dirs(&hmcl_dir.join("hmcl.json"), &hmcl_dir));
    }

    // Read PCL2's configured LaunchFolders from HKCU\Software\PCL (format: "Label>Path|...")
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        if let Ok(res) = std::process::Command::new("reg")
            .creation_flags(CREATE_NO_WINDOW)
            .args(["query", r"HKCU\Software\PCL", "/v", "LaunchFolders"])
            .output()
        {
            if res.status.success() {
                let text = String::from_utf8_lossy(&res.stdout);
                for line in text.lines() {
                    if let Some(idx) = line.find("REG_SZ") {
                        let val = line[idx + 6..].trim();
                        for part in val.split('|') {
                            let part = part.trim();
                            if part.is_empty() {
                                continue;
                            }
                            let (lbl, folder) = match part.split_once('>') {
                                Some((l, p)) => (l.trim(), p.trim()),
                                None => ("PCL2", part),
                            };
                            let p = PathBuf::from(folder);
                            if p.is_absolute() {
                                let label = if lbl.is_empty() {
                                    "PCL2".to_string()
                                } else {
                                    format!("PCL2 · {lbl}")
                                };
                                out.push((p, label));
                            }
                        }
                    }
                }
            }
        }
    }

    out
}

pub fn detect_known_game_dirs(existing: &[RegisteredGameDir]) -> Vec<GameDirHint> {
    let app_data = std::env::var("APPDATA").unwrap_or_default();
    let local_app_data = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let home = std::env::var("USERPROFILE").unwrap_or_default();

    let mut candidates: Vec<(PathBuf, String)> = vec![
        (PathBuf::from(&app_data).join(".minecraft"), "官方版 .minecraft".into()),
        (PathBuf::from(&app_data).join("PrismLauncher").join("instances"), "Prism Launcher".into()),
        (PathBuf::from(&local_app_data).join("PrismLauncher").join("instances"), "Prism Launcher".into()),
        (PathBuf::from(&app_data).join("ModrinthApp").join("profiles"), "Modrinth App".into()),
        (PathBuf::from(&app_data).join("ModrinthApp").join("projects"), "Modrinth App".into()),
        (PathBuf::from(&app_data).join("MultiMC").join("instances"), "MultiMC".into()),
        (PathBuf::from(&app_data).join("hmcl"), "HMCL".into()),
        (PathBuf::from(&app_data).join(".hmcl").join(".minecraft"), "HMCL".into()),
        (PathBuf::from(&app_data).join("BakaXL"), "BakaXL".into()),
        (PathBuf::from(&app_data).join("BakaXL").join(".minecraft"), "BakaXL".into()),
        (PathBuf::from(&home).join("curseforge").join("minecraft").join("Install"), "CurseForge App".into()),
        (PathBuf::from(&home).join("curseforge").join("minecraft").join("Instances"), "CurseForge App".into()),
        (PathBuf::from(&app_data).join("ATLauncher").join("instances"), "ATLauncher".into()),
        (PathBuf::from(&home).join(".minecraft"), "用户目录 .minecraft".into()),
        (PathBuf::from(&home).join("Desktop").join(".minecraft"), "桌面 .minecraft".into()),
        (PathBuf::from(&home).join("Downloads").join(".minecraft"), "下载目录 .minecraft".into()),
    ];
    candidates.extend(collect_launcher_shortcut_and_config_candidates(&home, &app_data));

    let registered: HashSet<String> = existing.iter().map(|d| path_key(&d.path)).collect();
    let mut seen = HashSet::new();
    let mut hints = Vec::new();

    for (path, label) in candidates {
        let path_str = path.to_string_lossy().to_string();
        if path_str.is_empty() {
            continue;
        }
        let key = path_key(&path_str);
        if registered.contains(&key) || !seen.insert(key) {
            continue;
        }
        let Some(detected) = detect_game_dir(&path) else {
            continue;
        };
        let count: usize = detected.roots.iter().map(|r| count_versions(r)).sum();
        if count == 0 {
            continue;
        }
        hints.push(GameDirHint {
            path: path_str,
            label,
            count,
            roots: detected.roots.len(),
        });
        if hints.len() >= 16 {
            break;
        }
    }
    hints
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scans_vanilla_and_fabric_profiles() {
        let tmp = std::env::temp_dir().join(format!("pizza-gd-test-{}", uuid::Uuid::new_v4()));
        let ver_dir = tmp.join("versions").join("1.21.4-Fabric");
        fs::create_dir_all(ver_dir.join("mods")).unwrap();
        fs::write(
            ver_dir.join("1.21.4-Fabric.json"),
            r#"{"id":"1.21.4-Fabric","clientVersion":"1.21.4","mainClass":"net.fabricmc.loader.impl.launch.knot.KnotClient","libraries":[{"name":"net.fabricmc:fabric-loader:0.16.10"}]}"#,
        )
        .unwrap();

        let detected = detect_game_dir(&tmp).expect("should detect root");
        assert_eq!(detected.kind, "root");
        let list = scan_root(&tmp);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].version, "1.21.4");
        assert_eq!(list[0].loader, "fabric");
        assert_eq!(list[0].loader_version, "0.16.10");
        assert!(list[0].isolated);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn detects_parent_dir_with_beside_dot_minecraft_and_chinese_version_names() {
        let tmp = std::env::temp_dir().join(format!("pizza-pcl-test-{}", uuid::Uuid::new_v4()));
        let mc = tmp.join(".minecraft");
        let ver_dir = mc.join("versions").join("你好，新蒸程！V1.8 正式版");
        fs::create_dir_all(ver_dir.join("mods")).unwrap();
        fs::write(
            ver_dir.join("你好，新蒸程！V1.8 正式版.json"),
            r#"{"id":"你好，新蒸程！V1.8 正式版","clientVersion":"1.21.1","mainClass":"cpw.mods.bootstraplauncher.BootstrapLauncher","libraries":[{"name":"net.neoforged:neoforge:21.1.1"}]}"#,
        )
        .unwrap();

        let detected = detect_game_dir(&tmp).expect("should detect .minecraft beside PCL dir");
        assert_eq!(detected.kind, "parent");
        assert_eq!(detected.roots.len(), 1);
        let list = scan_root(&detected.roots[0]);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "你好，新蒸程！V1.8 正式版");
        assert_eq!(list[0].version, "1.21.1");
        assert_eq!(list[0].loader, "neoforge");
        assert!(list[0].isolated);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn parses_hmcl_config_and_multimc_plain_minecraft_subfolder() {
        let tmp = std::env::temp_dir().join(format!("pizza-hmcl-test-{}", uuid::Uuid::new_v4()));
        let hmcl_json = tmp.join("hmcl.json");
        let custom_mc = tmp.join("CustomMC");
        fs::create_dir_all(custom_mc.join("versions")).unwrap();
        fs::write(
            &hmcl_json,
            format!(
                r#"{{"configurations":{{"Default":{{"gameDir":".minecraft"}},"ModpackA":{{"gameDir":{}}}}}}}"#,
                serde_json::to_string(&custom_mc.to_string_lossy()).unwrap()
            ),
        )
        .unwrap();

        let found = read_hmcl_config_dirs(&hmcl_json, &tmp);
        assert_eq!(found.len(), 2);
        assert!(found.iter().any(|(_, l)| l == "HMCL · ModpackA"));

        // Prism/MultiMC plain `minecraft` subfolder (without leading dot)
        let instances = tmp.join("instances");
        let pack_mc = instances.join("MyPack").join("minecraft");
        fs::create_dir_all(pack_mc.join("versions")).unwrap();
        fs::write(pack_mc.join("options.txt"), b"").unwrap();
        let det = detect_game_dir(&instances).expect("should detect instances/MyPack/minecraft");
        assert_eq!(det.kind, "parent");
        assert_eq!(det.roots.len(), 1);

        let _ = fs::remove_dir_all(&tmp);
    }
}
