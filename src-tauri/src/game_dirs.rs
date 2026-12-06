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
    pub label: String,
    pub count: usize,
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
    if is_minecraft_root(&beside, true) {
        roots.push(beside);
    }
    for child in child_directories(dir, MAX_ROOTS_PER_PARENT) {
        if is_minecraft_root(&child, true) {
            roots.push(child);
        } else {
            let nested = child.join(".minecraft");
            if is_minecraft_root(&nested, true) {
                roots.push(nested);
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
    let val: Value = serde_json::from_str(&text).ok()?;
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

pub fn detect_known_game_dirs(existing: &[RegisteredGameDir]) -> Vec<GameDirHint> {
    let app_data = std::env::var("APPDATA").unwrap_or_default();
    let local_app_data = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let home = std::env::var("USERPROFILE").unwrap_or_default();

    let candidates = [
        (PathBuf::from(&app_data).join(".minecraft"), "官方版 .minecraft"),
        (PathBuf::from(&app_data).join("PrismLauncher").join("instances"), "Prism Launcher"),
        (PathBuf::from(&local_app_data).join("PrismLauncher").join("instances"), "Prism Launcher"),
        (PathBuf::from(&app_data).join("ModrinthApp").join("projects"), "Modrinth App"),
        (PathBuf::from(&app_data).join("MultiMC").join("instances"), "MultiMC"),
        (PathBuf::from(&app_data).join("hmcl"), "HMCL"),
        (PathBuf::from(&home).join(".minecraft"), "用户目录 .minecraft"),
        (PathBuf::from(&home).join("Desktop").join(".minecraft"), "桌面 .minecraft"),
        (PathBuf::from(&home).join("Downloads").join(".minecraft"), "下载目录 .minecraft"),
    ];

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
            label: label.to_string(),
            count,
            roots: detected.roots.len(),
        });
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
}
