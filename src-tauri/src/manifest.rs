use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::time::Duration;

const OFFICIAL_MANIFEST: &str = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
const MIRROR_MANIFEST: &str = "https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManifestLatest {
    pub release: String,
    pub snapshot: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestVersion {
    pub id: String,
    #[serde(rename = "type")]
    pub version_type: String,
    pub release_time: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha1: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VersionManifest {
    pub latest: ManifestLatest,
    pub versions: Vec<ManifestVersion>,
}

pub async fn fetch_manifest(
    data_root: &Path,
    source_pref: &str,
    force: bool,
) -> Result<VersionManifest, String> {
    let cache_file = data_root.join("versions.json");
    if !force {
        if let Ok(meta) = fs::metadata(&cache_file) {
            if let Ok(modified) = meta.modified() {
                if modified.elapsed().unwrap_or(Duration::MAX) < Duration::from_secs(1800) {
                    if let Ok(raw) = fs::read_to_string(&cache_file) {
                        if let Ok(cached) = serde_json::from_str::<VersionManifest>(&raw) {
                            if !cached.versions.is_empty() {
                                return Ok(cached);
                            }
                        }
                    }
                }
            }
        }
    }

    let client = reqwest::Client::builder()
        .user_agent("PIZZA-Launcher/0.4.0")
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;

    let urls = if source_pref == "mirror" {
        [MIRROR_MANIFEST, OFFICIAL_MANIFEST]
    } else {
        [OFFICIAL_MANIFEST, MIRROR_MANIFEST]
    };

    let mut last_err = String::from("无法获取版本清单");
    for url in urls {
        match client.get(url).send().await {
            Ok(resp) if resp.status().is_success() => {
                if let Ok(manifest) = resp.json::<VersionManifest>().await {
                    if !manifest.versions.is_empty() {
                        if let Ok(text) = serde_json::to_string(&manifest) {
                            let _ = fs::write(&cache_file, text);
                        }
                        return Ok(manifest);
                    }
                }
            }
            Ok(resp) => last_err = format!("HTTP {}", resp.status()),
            Err(e) => last_err = e.to_string(),
        }
    }

    // Fallback to stale disk cache if offline
    if let Ok(raw) = fs::read_to_string(&cache_file) {
        if let Ok(cached) = serde_json::from_str::<VersionManifest>(&raw) {
            if !cached.versions.is_empty() {
                return Ok(cached);
            }
        }
    }

    Err(format!("无法连接 Minecraft 版本清单（{last_err}）"))
}
