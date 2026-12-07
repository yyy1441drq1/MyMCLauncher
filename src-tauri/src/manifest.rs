use crate::download::{format_reqwest_error, make_direct_http_client, make_http_client};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::time::Duration;

const OFFICIAL_MANIFEST: &str = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
const LEGACY_OFFICIAL_MANIFEST: &str =
    "https://launchermeta.mojang.com/mc/game/version_manifest_v2.json";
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

async fn try_fetch_once(client: &reqwest::Client, url: &str) -> Result<VersionManifest, String> {
    let resp = client
        .get(url)
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| format_reqwest_error(&e))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let manifest = resp
        .json::<VersionManifest>()
        .await
        .map_err(|e| format!("解析清单失败: {}", format_reqwest_error(&e)))?;
    if manifest.versions.is_empty() {
        return Err("版本列表为空".into());
    }
    Ok(manifest)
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

    // OpenBMCLAPI redirects to random community CDN nodes; a second try routes to another node if the first is slow.
    let urls: &[&str] = if source_pref == "mirror" {
        &[
            MIRROR_MANIFEST,
            MIRROR_MANIFEST,
            OFFICIAL_MANIFEST,
            LEGACY_OFFICIAL_MANIFEST,
        ]
    } else {
        &[
            OFFICIAL_MANIFEST,
            MIRROR_MANIFEST,
            MIRROR_MANIFEST,
            LEGACY_OFFICIAL_MANIFEST,
        ]
    };

    let primary_client = make_http_client();
    let mut last_err = String::from("无法获取版本清单");

    for url in urls {
        match try_fetch_once(&primary_client, url).await {
            Ok(manifest) => {
                if let Ok(text) = serde_json::to_string(&manifest) {
                    let _ = fs::write(&cache_file, text);
                }
                return Ok(manifest);
            }
            Err(e) => {
                last_err = e;
            }
        }
    }

    // Fallback: retry bypassing system proxy in case a stale/closed local proxy (e.g. Clash) is still enabled in Windows
    let direct_client = make_direct_http_client();
    for url in [MIRROR_MANIFEST, OFFICIAL_MANIFEST] {
        match try_fetch_once(&direct_client, url).await {
            Ok(manifest) => {
                if let Ok(text) = serde_json::to_string(&manifest) {
                    let _ = fs::write(&cache_file, text);
                }
                return Ok(manifest);
            }
            Err(e) => {
                last_err = e;
            }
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
