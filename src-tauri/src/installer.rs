use crate::download::{
    atomic_rename, download_batch, download_file, make_http_client, sha1_file, verify_artifact,
    DownloadArtifact,
};
use crate::java;
use crate::jobs::JobHandle;
use crate::launch::{maven_to_path, rules_allow_windows_x64};
use crate::manifest;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const MIRROR_HOST: &str = "https://bmclapi2.bangbang93.com";
const FORGE_MAVEN: &str = "https://maven.minecraftforge.net";
const FORGE_LEGACY_MAVEN: &str = "https://files.minecraftforge.net/maven";
const NEO_MAVEN: &str = "https://maven.neoforged.net/releases/net/neoforged";
const RESOURCES_HOST: &str = "https://resources.download.minecraft.net";
const JAVA_RUNTIME_ALL: &str =
    "https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoaderVersionItem {
    pub id: String,
    pub stable: bool,
}

#[derive(Debug, Clone)]
pub struct InstallSpec {
    pub version: String,
    pub loader: String,
    pub loader_version: String,
    pub dir_path: Option<PathBuf>,
    pub java_override: String,
    pub optifine_file: Option<PathBuf>,
}

#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct InstallResult {
    pub profile: String,
    pub loader_version: String,
    pub java_major: u32,
    pub version_type: String,
}

pub fn is_valid_loader(loader: &str) -> bool {
    matches!(
        loader,
        "vanilla" | "fabric" | "forge" | "neoforge" | "optifine" | "quilt"
    )
}

pub fn safe_version_id(input: &str) -> Result<String, String> {
    let s = input.trim();
    if s.is_empty()
        || s.len() > 100
        || !s
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '+' | '-' | ' '))
        || s.contains("..")
        || s.contains('/')
        || s.contains('\\')
    {
        return Err("版本号无效".into());
    }
    Ok(s.to_string())
}

pub fn mirror_urls(url: &str, prefer_mirror: bool) -> Vec<String> {
    let clean = if let Some(rest) = url.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        url.to_string()
    };

    if let Some(rel) = clean
        .strip_prefix(&format!("{FORGE_MAVEN}/"))
        .or_else(|| clean.strip_prefix(&format!("{FORGE_LEGACY_MAVEN}/")))
    {
        let alt = format!("{MIRROR_HOST}/maven/{rel}");
        let mut official = vec![
            format!("{FORGE_MAVEN}/{rel}"),
            clean.clone(),
            format!("{FORGE_LEGACY_MAVEN}/{rel}"),
        ];
        official.dedup();
        return if prefer_mirror {
            let mut out = vec![alt];
            out.extend(official);
            out
        } else {
            let mut out = official;
            out.push(alt);
            out
        };
    }

    if let Some(rel) = clean.strip_prefix(&format!("{NEO_MAVEN}/")) {
        let alt = format!("{MIRROR_HOST}/maven/net/neoforged/{rel}");
        return if prefer_mirror {
            vec![alt, clean]
        } else {
            vec![clean, alt]
        };
    }

    let mojang_hosts = [
        ("https://piston-meta.mojang.com", ""),
        ("https://piston-data.mojang.com", ""),
        ("https://launchermeta.mojang.com", ""),
        ("https://launcher.mojang.com", ""),
        ("https://libraries.minecraft.net", "/maven"),
        (RESOURCES_HOST, "/assets"),
    ];
    for (host, prefix) in mojang_hosts {
        if let Some(path) = clean.strip_prefix(host) {
            let alt = format!("{MIRROR_HOST}{prefix}{path}");
            let mut official = vec![clean.clone()];
            if host == "https://piston-data.mojang.com" && path.starts_with("/v1/objects/") {
                official.push(format!("https://launcher.mojang.com{path}"));
            }
            return if prefer_mirror {
                let mut out = vec![alt];
                out.extend(official);
                out
            } else {
                let mut out = official;
                out.push(alt);
                out
            };
        }
    }

    vec![clean]
}

fn compare_versions_desc(a: &str, b: &str) -> std::cmp::Ordering {
    let split = |s: &str| -> Vec<(bool, u64, String)> {
        let mut out = Vec::new();
        let mut cur = String::new();
        let mut cur_num: Option<bool> = None;
        for ch in s.chars() {
            let is_d = ch.is_ascii_digit();
            if cur_num.is_some() && cur_num != Some(is_d) {
                let n = cur.parse::<u64>().unwrap_or(0);
                out.push((cur_num.unwrap(), n, std::mem::take(&mut cur)));
            }
            cur_num = Some(is_d);
            cur.push(ch);
        }
        if !cur.is_empty() {
            let n = cur.parse::<u64>().unwrap_or(0);
            out.push((cur_num.unwrap_or(false), n, cur));
        }
        out
    };
    let va = split(a);
    let vb = split(b);
    for (xa, xb) in va.iter().zip(vb.iter()) {
        let ord = match (xa.0, xb.0) {
            (true, true) => xb.1.cmp(&xa.1),
            _ => xb.2.cmp(&xa.2),
        };
        if ord != std::cmp::Ordering::Equal {
            return ord;
        }
    }
    vb.len().cmp(&va.len())
}

fn extract_xml_versions(xml: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<version>") {
        let after = &rest[start + 9..];
        if let Some(end) = after.find("</version>") {
            let v = after[..end].trim();
            if !v.is_empty() {
                out.push(v.to_string());
            }
            rest = &after[end + 10..];
        } else {
            break;
        }
    }
    out
}

pub async fn loader_versions(
    version: &str,
    loader: &str,
    prefer_mirror: bool,
) -> Result<Vec<LoaderVersionItem>, String> {
    let ver = safe_version_id(version)?;
    let client = make_http_client();
    let mut results: Vec<LoaderVersionItem> = Vec::new();

    match loader {
        "fabric" => {
            let urls = if prefer_mirror {
                vec![
                    format!("{MIRROR_HOST}/fabric-meta/v2/versions/loader/{ver}"),
                    format!("https://meta.fabricmc.net/v2/versions/loader/{ver}"),
                ]
            } else {
                vec![
                    format!("https://meta.fabricmc.net/v2/versions/loader/{ver}"),
                    format!("{MIRROR_HOST}/fabric-meta/v2/versions/loader/{ver}"),
                ]
            };
            let val = fetch_first_json(&client, &urls).await?;
            if let Some(arr) = val.as_array() {
                for row in arr {
                    if let Some(id) = row
                        .get("loader")
                        .and_then(|l| l.get("version"))
                        .and_then(|v| v.as_str())
                    {
                        let stable = row
                            .get("loader")
                            .and_then(|l| l.get("stable"))
                            .and_then(|v| v.as_bool())
                            .unwrap_or(true);
                        results.push(LoaderVersionItem {
                            id: id.to_string(),
                            stable,
                        });
                    }
                }
            }
        }
        "quilt" => {
            let urls = vec![
                format!("https://meta.quiltmc.org/v3/versions/loader/{ver}"),
                format!("{MIRROR_HOST}/quilt-meta/v3/versions/loader/{ver}"),
            ];
            let val = fetch_first_json(&client, &urls).await?;
            if let Some(arr) = val.as_array() {
                for row in arr {
                    if let Some(id) = row
                        .get("loader")
                        .and_then(|l| l.get("version"))
                        .and_then(|v| v.as_str())
                    {
                        results.push(LoaderVersionItem {
                            id: id.to_string(),
                            stable: !id.contains('-'),
                        });
                    }
                }
            }
        }
        "forge" | "neoforge" => {
            let is_forge = loader == "forge";
            let transitional = ver == "1.20.1";
            let official_xml = if is_forge {
                format!("{FORGE_MAVEN}/net/minecraftforge/forge/maven-metadata.xml")
            } else if transitional {
                format!("{NEO_MAVEN}/forge/maven-metadata.xml")
            } else {
                format!("{NEO_MAVEN}/neoforge/maven-metadata.xml")
            };
            let mirror_xml = if is_forge {
                format!("{MIRROR_HOST}/maven/net/minecraftforge/forge/maven-metadata.xml")
            } else if transitional {
                format!("{MIRROR_HOST}/maven/net/neoforged/forge/maven-metadata.xml")
            } else {
                format!("{MIRROR_HOST}/maven/net/neoforged/neoforge/maven-metadata.xml")
            };
            let urls = if prefer_mirror {
                vec![mirror_xml, official_xml]
            } else {
                vec![official_xml, mirror_xml]
            };
            let xml = fetch_first_text(&client, &urls).await?;
            let parts: Vec<&str> = ver.split('.').collect();
            let major = parts.first().copied().unwrap_or("1");
            let minor = parts.get(1).copied().unwrap_or("0");
            let patch = parts.get(2).copied().unwrap_or("0");
            let prefix = if is_forge || transitional {
                format!("{ver}-")
            } else if major == "1" {
                format!("{minor}.{patch}.")
            } else {
                format!("{major}.{minor}.{patch}.")
            };

            for raw_id in extract_xml_versions(&xml) {
                if !raw_id.starts_with(&prefix) {
                    continue;
                }
                let id = if is_forge {
                    raw_id[prefix.len()..].to_string()
                } else {
                    raw_id.clone()
                };
                let lower = raw_id.to_lowercase();
                let stable = !(lower.contains("-alpha")
                    || lower.contains("-beta")
                    || lower.contains("-rc")
                    || lower.contains("snapshot"));
                results.push(LoaderVersionItem { id, stable });
            }
            results.sort_by(|a, b| compare_versions_desc(&a.id, &b.id));

            if is_forge {
                if let Ok(promos) = fetch_first_json(
                    &client,
                    &["https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json".to_string()],
                )
                .await
                {
                    if let Some(rec) = promos
                        .get("promos")
                        .and_then(|p| p.get(format!("{ver}-recommended")))
                        .and_then(|v| v.as_str())
                    {
                        if let Some(pos) = results.iter().position(|r| r.id == rec) {
                            let item = results.remove(pos);
                            results.insert(0, item);
                        }
                    }
                }
            }
        }
        "optifine" => {
            let bmcl_url = format!("{MIRROR_HOST}/optifine/{ver}");
            if let Ok(val) = fetch_first_json(&client, &[bmcl_url]).await {
                if let Some(arr) = val.as_array() {
                    for row in arr {
                        let of_type = row.get("type").and_then(|v| v.as_str()).unwrap_or("");
                        let of_patch = row.get("patch").and_then(|v| v.as_str()).unwrap_or("");
                        if !of_type.is_empty() && !of_patch.is_empty() {
                            let lower = of_patch.to_lowercase();
                            let stable = !lower.starts_with("pre") && !lower.contains("_pre");
                            results.push(LoaderVersionItem {
                                id: format!("{of_type} {of_patch}"),
                                stable,
                            });
                        }
                    }
                }
            }
            results.sort_by(|a, b| compare_versions_desc(&a.id, &b.id));
        }
        "vanilla" => {}
        _ => return Err("不支持的模组加载器".into()),
    }

    // Stable versions first while keeping relative version order
    results.sort_by(|a, b| b.stable.cmp(&a.stable));
    Ok(results)
}

async fn fetch_first_text(client: &reqwest::Client, urls: &[String]) -> Result<String, String> {
    let mut last_err = String::from("网络请求失败");
    for url in urls {
        match client.get(url).send().await {
            Ok(resp) if resp.status().is_success() => match resp.text().await {
                Ok(t) => return Ok(t),
                Err(e) => last_err = e.to_string(),
            },
            Ok(resp) => last_err = format!("HTTP {} ({url})", resp.status().as_u16()),
            Err(e) => last_err = format!("{url}: {e}"),
        }
    }
    Err(last_err)
}

async fn fetch_first_json(client: &reqwest::Client, urls: &[String]) -> Result<Value, String> {
    let text = fetch_first_text(client, urls).await?;
    serde_json::from_str(&text).map_err(|e| format!("解析 JSON 失败: {e}"))
}

fn build_library_artifacts(
    ver_json: &Value,
    mc_root: &Path,
    reuse_roots: &[PathBuf],
    prefer_mirror: bool,
) -> Vec<DownloadArtifact> {
    let mut out = Vec::new();
    let libs_dir = mc_root.join("libraries");

    if let Some(libs) = ver_json.get("libraries").and_then(|v| v.as_array()) {
        for lib in libs {
            if !rules_allow_windows_x64(lib) {
                continue;
            }
            // Primary artifact
            if let Some(art) = lib.get("downloads").and_then(|d| d.get("artifact")) {
                if let Some(rel) = art.get("path").and_then(|v| v.as_str()) {
                    let target = libs_dir.join(rel);
                    let mut urls = Vec::new();
                    if let Some(u) = art.get("url").and_then(|v| v.as_str()) {
                        if !u.is_empty() {
                            urls.extend(mirror_urls(u, prefer_mirror));
                        }
                    }
                    urls.push(format!("https://repo.maven.apache.org/maven2/{rel}"));
                    urls.push(format!("{MIRROR_HOST}/maven/{rel}"));
                    urls.retain(|u| u.starts_with("https://") || u.starts_with("http://"));
                    let candidates = reuse_roots
                        .iter()
                        .map(|r| r.join("libraries").join(rel))
                        .collect();
                    out.push(DownloadArtifact {
                        urls,
                        target,
                        sha1: art.get("sha1").and_then(|v| v.as_str()).map(String::from),
                        sha256: None,
                        size: art.get("size").and_then(|v| v.as_u64()),
                        verify_zip: rel.ends_with(".jar") || rel.ends_with(".zip"),
                        candidates,
                    });
                }
            } else if let Some(name) = lib.get("name").and_then(|v| v.as_str()) {
                // Maven coordinate without downloads.artifact (common in Fabric / Quilt / legacy Forge)
                if let Some(rel) = maven_to_path(name) {
                    let target = libs_dir.join(&rel);
                    let base = lib
                        .get("url")
                        .and_then(|v| v.as_str())
                        .unwrap_or("https://libraries.minecraft.net/");
                    let base_clean = base.trim_end_matches('/');
                    let primary = format!("{base_clean}/{rel}");
                    let mut urls = mirror_urls(&primary, prefer_mirror);
                    urls.push(format!("https://maven.fabricmc.net/{rel}"));
                    urls.push(format!("https://maven.quiltmc.org/repository/release/{rel}"));
                    urls.push(format!("https://repo.maven.apache.org/maven2/{rel}"));
                    urls.push(format!("{MIRROR_HOST}/maven/{rel}"));
                    let candidates = reuse_roots
                        .iter()
                        .map(|r| r.join("libraries").join(&rel))
                        .collect();
                    out.push(DownloadArtifact {
                        urls,
                        target,
                        sha1: lib.get("sha1").and_then(|v| v.as_str()).map(String::from),
                        sha256: None,
                        size: lib.get("size").and_then(|v| v.as_u64()),
                        verify_zip: rel.ends_with(".jar") || rel.ends_with(".zip"),
                        candidates,
                    });
                }
            }

            // Windows native classifier
            if let Some(nat_key) = lib
                .get("natives")
                .and_then(|n| n.get("windows"))
                .and_then(|v| v.as_str())
            {
                let key = nat_key.replace("${arch}", "64");
                if let Some(cls) = lib
                    .get("downloads")
                    .and_then(|d| d.get("classifiers"))
                    .and_then(|c| c.get(&key))
                {
                    if let Some(rel) = cls.get("path").and_then(|v| v.as_str()) {
                        let target = libs_dir.join(rel);
                        let mut urls = Vec::new();
                        if let Some(u) = cls.get("url").and_then(|v| v.as_str()) {
                            urls.extend(mirror_urls(u, prefer_mirror));
                        }
                        let candidates = reuse_roots
                            .iter()
                            .map(|r| r.join("libraries").join(rel))
                            .collect();
                        out.push(DownloadArtifact {
                            urls,
                            target,
                            sha1: cls.get("sha1").and_then(|v| v.as_str()).map(String::from),
                            sha256: None,
                            size: cls.get("size").and_then(|v| v.as_u64()),
                            verify_zip: true,
                            candidates,
                        });
                    }
                }
            }
        }
    }
    out
}

fn build_asset_artifacts(
    index_json: &Value,
    mc_root: &Path,
    reuse_roots: &[PathBuf],
    prefer_mirror: bool,
) -> Vec<DownloadArtifact> {
    let mut out = Vec::new();
    let objects_dir = mc_root.join("assets").join("objects");
    if let Some(objects) = index_json.get("objects").and_then(|v| v.as_object()) {
        let mut seen = HashSet::new();
        for (_name, obj) in objects {
            let Some(hash) = obj.get("hash").and_then(|v| v.as_str()) else {
                continue;
            };
            if hash.len() < 4 || !seen.insert(hash.to_string()) {
                continue;
            }
            let prefix = &hash[..2];
            let rel = format!("{prefix}/{hash}");
            let target = objects_dir.join(prefix).join(hash);
            let official = format!("{RESOURCES_HOST}/{rel}");
            let alt = format!("{MIRROR_HOST}/assets/{rel}");
            let urls = if prefer_mirror {
                vec![alt, official]
            } else {
                vec![official, alt]
            };
            let candidates = reuse_roots
                .iter()
                .map(|r| r.join("assets").join("objects").join(prefix).join(hash))
                .collect();
            out.push(DownloadArtifact {
                urls,
                target,
                sha1: Some(hash.to_string()),
                sha256: None,
                size: obj.get("size").and_then(|v| v.as_u64()),
                verify_zip: false,
                candidates,
            });
        }
    }
    out
}

/// Find a local Java with the required major version or automatically download Mojang's managed runtime.
pub async fn resolve_or_download_java(
    client: &reqwest::Client,
    data_root: &Path,
    major: u32,
    component: &str,
    explicit_java: &str,
    prefer_mirror: bool,
    threads: usize,
    job: &JobHandle,
) -> Result<String, String> {
    let clean_explicit = explicit_java.trim();
    if !clean_explicit.is_empty() {
        let info = java::java_info(Path::new(clean_explicit))?;
        if info.major != major {
            return Err(format!(
                "所选 Java 为 {}，此游戏版本需要 Java {}",
                info.major, major
            ));
        }
        return Ok(info.path);
    }

    let comp = safe_version_id(if component.is_empty() {
        "jre-legacy"
    } else {
        component
    })?;
    let dest = data_root.join("java").join(&comp);
    let managed = dest.join("bin").join("java.exe");
    if let Ok(info) = java::java_info(&managed) {
        if info.major == major {
            return Ok(info.path);
        }
    }

    let existing = java::list_java(&[], data_root);
    if let Some(found) = existing.into_iter().find(|j| j.major == major) {
        return Ok(found.path);
    }

    // Download Mojang official Java runtime for windows-x64
    job.update(format!("获取 Java {major} 下载清单"), None);
    let all = fetch_first_json(client, &mirror_urls(JAVA_RUNTIME_ALL, prefer_mirror)).await?;
    let runtime_entry = all
        .get("windows-x64")
        .and_then(|w| w.get(&comp))
        .and_then(|arr| arr.as_array())
        .and_then(|arr| arr.first())
        .ok_or_else(|| format!("Mojang 没有提供当前系统的 Java {major} 运行时（{comp}）"))?;

    let manifest_obj = runtime_entry
        .get("manifest")
        .ok_or("Java 运行时清单字段缺失")?;
    let manifest_url = manifest_obj
        .get("url")
        .and_then(|v| v.as_str())
        .ok_or("Java 运行时清单地址缺失")?;
    let manifest_sha1 = manifest_obj
        .get("sha1")
        .and_then(|v| v.as_str())
        .map(String::from);
    let manifest_size = manifest_obj.get("size").and_then(|v| v.as_u64());

    let manifest_path = data_root
        .join("cache")
        .join("java")
        .join(format!("{comp}.json"));
    let manifest_art = DownloadArtifact {
        urls: mirror_urls(manifest_url, prefer_mirror),
        target: manifest_path.clone(),
        sha1: manifest_sha1,
        sha256: None,
        size: manifest_size,
        verify_zip: false,
        candidates: vec![],
    };
    download_file(client, &manifest_art, &job.token(), |_, _, _| {}).await?;

    let manifest_val: Value = serde_json::from_str(
        &fs::read_to_string(&manifest_path).map_err(|e| format!("读取 Java 清单失败: {e}"))?,
    )
    .map_err(|e| format!("解析 Java 清单失败: {e}"))?;

    let mut file_artifacts = Vec::new();
    if let Some(files) = manifest_val.get("files").and_then(|v| v.as_object()) {
        for (rel, entry) in files {
            let kind = entry.get("type").and_then(|v| v.as_str()).unwrap_or("");
            let target = dest.join(rel);
            if kind == "directory" {
                let _ = fs::create_dir_all(&target);
            } else if kind == "file" {
                if let Some(raw) = entry.get("downloads").and_then(|d| d.get("raw")) {
                    if let Some(url) = raw.get("url").and_then(|v| v.as_str()) {
                        file_artifacts.push(DownloadArtifact {
                            urls: mirror_urls(url, prefer_mirror),
                            target,
                            sha1: raw.get("sha1").and_then(|v| v.as_str()).map(String::from),
                            sha256: None,
                            size: raw.get("size").and_then(|v| v.as_u64()),
                            verify_zip: false,
                            candidates: vec![],
                        });
                    }
                }
            }
        }
    }

    let j = job.clone();
    let label = format!("安装 Java {major}");
    download_batch(client, file_artifacts, threads, job.token(), move |p| {
        j.report_transfer(Some(&label), p.bytes, p.total, p.speed, Some(p.remaining));
    })
    .await?;

    let info = java::java_info(&managed)?;
    if info.major != major {
        return Err(format!("自动下载的 Java 运行时版本（{}）与需求（{major}）不匹配", info.major));
    }
    java::invalidate_java_cache();
    Ok(info.path)
}

/// Complete installation of Vanilla or a Mod Loader into `runtime` (or `spec.dir_path`).
pub async fn install_game(
    spec: &InstallSpec,
    data_root: &Path,
    reuse_roots: &[PathBuf],
    prefer_mirror: bool,
    threads: usize,
    job: &JobHandle,
) -> Result<InstallResult, String> {
    if !is_valid_loader(&spec.loader) {
        return Err("未知模组加载器".into());
    }
    let version = safe_version_id(&spec.version)?;
    let mc_root = spec
        .dir_path
        .clone()
        .unwrap_or_else(|| data_root.join("runtime"));
    fs::create_dir_all(&mc_root).map_err(|e| format!("无法创建游戏目录: {e}"))?;

    let mut all_reuse = reuse_roots.to_vec();
    let own_runtime = data_root.join("runtime");
    if mc_root != own_runtime {
        all_reuse.insert(0, own_runtime);
    }

    let client = make_http_client();
    job.checkpoint().await?;

    // 1. Fetch version manifest & find metadata
    job.report_percent(&format!("读取 Minecraft {version} 版本清单"), 2, 0, None);
    let source_pref = if prefer_mirror { "mirror" } else { "official" };
    let mf = manifest::fetch_manifest(data_root, source_pref, false).await?;
    let meta = mf
        .versions
        .iter()
        .find(|v| v.id == version)
        .ok_or_else(|| format!("找不到 Minecraft {version}"))?;
    let version_type = meta.version_type.clone();
    let meta_url = meta
        .url
        .as_deref()
        .ok_or_else(|| format!("Minecraft {version} 清单缺少下载地址"))?;

    // Resolve loader version if needed
    let mut loader_version = spec.loader_version.trim().to_string();
    if loader_version.is_empty()
        && spec.loader != "vanilla"
        && !(spec.loader == "optifine" && spec.optifine_file.is_some())
    {
        let list = loader_versions(&version, &spec.loader, prefer_mirror).await?;
        loader_version = list
            .first()
            .map(|r| r.id.clone())
            .ok_or_else(|| format!("没有与 Minecraft {version} 匹配的加载器版本"))?;
    }

    // 2. Download version JSON
    let ver_json_path = mc_root
        .join("versions")
        .join(&version)
        .join(format!("{version}.json"));
    let ver_json_art = DownloadArtifact {
        urls: mirror_urls(meta_url, prefer_mirror),
        target: ver_json_path.clone(),
        sha1: meta.sha1.clone(),
        sha256: None,
        size: None,
        verify_zip: false,
        candidates: all_reuse
            .iter()
            .map(|r| {
                r.join("versions")
                    .join(&version)
                    .join(format!("{version}.json"))
            })
            .collect(),
    };
    download_file(&client, &ver_json_art, &job.token(), |_, _, _| {}).await?;
    let base_json: Value = serde_json::from_str(
        &fs::read_to_string(&ver_json_path).map_err(|e| format!("读取版本清单失败: {e}"))?,
    )
    .map_err(|e| format!("解析版本清单失败: {e}"))?;
    job.report_percent(&format!("已读取 Minecraft {version} 版本信息"), 5, 0, None);

    // 3. Download client JAR
    let client_dl = base_json
        .get("downloads")
        .and_then(|d| d.get("client"))
        .ok_or("此版本没有可校验的客户端")?;
    let client_url = client_dl
        .get("url")
        .and_then(|v| v.as_str())
        .ok_or("客户端下载地址缺失")?;
    let client_jar_path = mc_root
        .join("versions")
        .join(&version)
        .join(format!("{version}.jar"));
    let client_art = DownloadArtifact {
        urls: mirror_urls(client_url, prefer_mirror),
        target: client_jar_path.clone(),
        sha1: client_dl
            .get("sha1")
            .and_then(|v| v.as_str())
            .map(String::from),
        sha256: None,
        size: client_dl.get("size").and_then(|v| v.as_u64()),
        verify_zip: true,
        candidates: all_reuse
            .iter()
            .map(|r| {
                r.join("versions")
                    .join(&version)
                    .join(format!("{version}.jar"))
            })
            .collect(),
    };
    {
        let j = job.clone();
        let label = format!("下载 Minecraft {version} 客户端");
        let last_at = Arc::new(std::sync::Mutex::new(std::time::Instant::now()));
        let last_b = Arc::new(std::sync::atomic::AtomicU64::new(0));
        download_file(&client, &client_art, &job.token(), move |cur, tot, _| {
            let pct = if tot > 0 {
                5 + ((cur.saturating_mul(15) / tot) as u32).min(15)
            } else {
                10
            };
            let mut spd = 0u64;
            if let Ok(mut t) = last_at.lock() {
                let dt = t.elapsed().as_millis() as u64;
                if dt >= 180 {
                    let prev = last_b.swap(cur, std::sync::atomic::Ordering::Relaxed);
                    spd = cur.saturating_sub(prev).saturating_mul(1000) / dt.max(1);
                    *t = std::time::Instant::now();
                }
            }
            j.report_percent(&label, pct, spd, None);
        })
        .await?;
    }

    // 4. Resolve or auto-download matching Java runtime
    let java_major = base_json
        .get("javaVersion")
        .and_then(|j| j.get("majorVersion"))
        .and_then(|v| v.as_u64())
        .unwrap_or(8) as u32;
    let java_component = base_json
        .get("javaVersion")
        .and_then(|j| j.get("component"))
        .and_then(|v| v.as_str())
        .unwrap_or("jre-legacy");
    let java_exe = resolve_or_download_java(
        &client,
        data_root,
        java_major,
        java_component,
        &spec.java_override,
        prefer_mirror,
        threads,
        job,
    )
    .await?;
    job.report_percent("Java 运行时已就绪", 24, 0, None);

    // 5. Download vanilla libraries
    let base_libs = build_library_artifacts(&base_json, &mc_root, &all_reuse, prefer_mirror);
    {
        let j = job.clone();
        download_batch(&client, base_libs, threads, job.token(), move |p| {
            let sub = if p.total > 0 {
                ((p.bytes.saturating_mul(22) / p.total) as u32).min(22)
            } else {
                0
            };
            j.report_percent("下载 Minecraft 依赖库", 24 + sub, p.speed, Some(p.remaining));
        })
        .await?;
    }

    // 6. Download asset index & asset objects
    if let Some(asset_idx) = base_json.get("assetIndex") {
        if let (Some(idx_id), Some(idx_url)) = (
            asset_idx.get("id").and_then(|v| v.as_str()),
            asset_idx.get("url").and_then(|v| v.as_str()),
        ) {
            let idx_path = mc_root
                .join("assets")
                .join("indexes")
                .join(format!("{idx_id}.json"));
            let idx_art = DownloadArtifact {
                urls: mirror_urls(idx_url, prefer_mirror),
                target: idx_path.clone(),
                sha1: asset_idx
                    .get("sha1")
                    .and_then(|v| v.as_str())
                    .map(String::from),
                sha256: None,
                size: asset_idx.get("size").and_then(|v| v.as_u64()),
                verify_zip: false,
                candidates: all_reuse
                    .iter()
                    .map(|r| {
                        r.join("assets")
                            .join("indexes")
                            .join(format!("{idx_id}.json"))
                    })
                    .collect(),
            };
            download_file(&client, &idx_art, &job.token(), |_, _, _| {}).await?;
            let idx_val: Value = serde_json::from_str(
                &fs::read_to_string(&idx_path).map_err(|e| format!("读取资源索引失败: {e}"))?,
            )
            .map_err(|e| format!("解析资源索引失败: {e}"))?;
            let asset_arts = build_asset_artifacts(&idx_val, &mc_root, &all_reuse, prefer_mirror);
            let j = job.clone();
            download_batch(&client, asset_arts, threads, job.token(), move |p| {
                let sub = if p.total > 0 {
                    ((p.bytes.saturating_mul(32) / p.total) as u32).min(32)
                } else {
                    0
                };
                j.report_percent("下载游戏资源", 46 + sub, p.speed, Some(p.remaining));
            })
            .await?;
        }
    }

    // 7. Install Mod Loader (if not vanilla)
    let profile_id = match spec.loader.as_str() {
        "vanilla" => version.clone(),
        "fabric" => {
            job.report_percent("安装 Fabric", 80, 0, None);
            let urls = if prefer_mirror {
                vec![
                    format!(
                        "{MIRROR_HOST}/fabric-meta/v2/versions/loader/{version}/{loader_version}/profile/json"
                    ),
                    format!(
                        "https://meta.fabricmc.net/v2/versions/loader/{version}/{loader_version}/profile/json"
                    ),
                ]
            } else {
                vec![
                    format!(
                        "https://meta.fabricmc.net/v2/versions/loader/{version}/{loader_version}/profile/json"
                    ),
                    format!(
                        "{MIRROR_HOST}/fabric-meta/v2/versions/loader/{version}/{loader_version}/profile/json"
                    ),
                ]
            };
            let profile = fetch_first_json(&client, &urls).await?;
            let id = safe_version_id(
                profile
                    .get("id")
                    .and_then(|v| v.as_str())
                    .ok_or("Fabric 配置缺少版本 ID")?,
            )?;
            write_version_json(&mc_root, &id, &profile)?;
            let loader_libs = build_library_artifacts(&profile, &mc_root, &all_reuse, prefer_mirror);
            let j = job.clone();
            download_batch(&client, loader_libs, threads, job.token(), move |p| {
                let sub = if p.total > 0 {
                    ((p.bytes.saturating_mul(16) / p.total) as u32).min(16)
                } else {
                    0
                };
                j.report_percent("下载 Fabric 依赖", 82 + sub, p.speed, Some(p.remaining));
            })
            .await?;
            id
        }
        "quilt" => {
            job.report_percent("安装 Quilt", 80, 0, None);
            let urls = vec![
                format!(
                    "https://meta.quiltmc.org/v3/versions/loader/{version}/{loader_version}/profile/json"
                ),
                format!(
                    "{MIRROR_HOST}/quilt-meta/v3/versions/loader/{version}/{loader_version}/profile/json"
                ),
            ];
            let profile = fetch_first_json(&client, &urls).await?;
            let id = safe_version_id(
                profile
                    .get("id")
                    .and_then(|v| v.as_str())
                    .ok_or("Quilt 配置缺少版本 ID")?,
            )?;
            write_version_json(&mc_root, &id, &profile)?;
            let loader_libs = build_library_artifacts(&profile, &mc_root, &all_reuse, prefer_mirror);
            let j = job.clone();
            download_batch(&client, loader_libs, threads, job.token(), move |p| {
                let sub = if p.total > 0 {
                    ((p.bytes.saturating_mul(16) / p.total) as u32).min(16)
                } else {
                    0
                };
                j.report_percent("下载 Quilt 依赖", 82 + sub, p.speed, Some(p.remaining));
            })
            .await?;
            id
        }
        "forge" | "neoforge" => {
            install_forge_or_neoforge(
                &client,
                &spec.loader,
                &version,
                &loader_version,
                &mc_root,
                &base_json,
                &client_jar_path,
                &java_exe,
                &all_reuse,
                prefer_mirror,
                threads,
                job,
            )
            .await?
        }
        "optifine" => {
            let (id, resolved_of_ver) = install_optifine(
                &client,
                &version,
                &loader_version,
                spec.optifine_file.as_deref(),
                data_root,
                &mc_root,
                &client_jar_path,
                &java_exe,
                prefer_mirror,
                job,
            )
            .await?;
            if !resolved_of_ver.is_empty() {
                loader_version = resolved_of_ver;
            }
            id
        }
        _ => return Err("不支持的加载器".into()),
    };

    // 8. Logging config
    if let Some(log_file) = base_json
        .get("logging")
        .and_then(|l| l.get("client"))
        .and_then(|c| c.get("file"))
    {
        if let (Some(id), Some(url)) = (
            log_file.get("id").and_then(|v| v.as_str()),
            log_file.get("url").and_then(|v| v.as_str()),
        ) {
            let target = mc_root.join("assets").join("log_configs").join(id);
            let art = DownloadArtifact {
                urls: mirror_urls(url, prefer_mirror),
                target,
                sha1: log_file
                    .get("sha1")
                    .and_then(|v| v.as_str())
                    .map(String::from),
                sha256: None,
                size: log_file.get("size").and_then(|v| v.as_u64()),
                verify_zip: false,
                candidates: vec![],
            };
            let _ = download_file(&client, &art, &job.token(), |_, _, _| {}).await;
        }
    }

    job.report_percent("安装完成", 100, 0, Some(0));
    Ok(InstallResult {
        profile: profile_id,
        loader_version,
        java_major,
        version_type,
    })
}

fn write_version_json(mc_root: &Path, id: &str, val: &Value) -> Result<(), String> {
    let dir = mc_root.join("versions").join(id);
    fs::create_dir_all(&dir).map_err(|e| format!("创建版本目录失败: {e}"))?;
    let path = dir.join(format!("{id}.json"));
    let tmp = dir.join(format!("{id}.json.tmp"));
    let text = serde_json::to_string_pretty(val).map_err(|e| e.to_string())?;
    fs::write(&tmp, text).map_err(|e| format!("写入版本配置失败: {e}"))?;
    atomic_rename(&tmp, &path)
}

#[allow(clippy::too_many_arguments)]
async fn install_forge_or_neoforge(
    client: &reqwest::Client,
    loader: &str,
    mc_version: &str,
    loader_version: &str,
    mc_root: &Path,
    base_json: &Value,
    client_jar: &Path,
    java_exe: &str,
    reuse_roots: &[PathBuf],
    prefer_mirror: bool,
    threads: usize,
    job: &JobHandle,
) -> Result<String, String> {
    let is_forge = loader == "forge";
    let (installer_rel, installer_urls) = if is_forge {
        let old_coord = mc_version.starts_with("1.7.") || mc_version.starts_with("1.8.");
        let short = if old_coord && loader_version.ends_with(&format!("-{mc_version}")) {
            &loader_version[..loader_version.len() - mc_version.len() - 1]
        } else {
            loader_version
        };
        let artifact = if old_coord {
            format!("{mc_version}-{short}-{mc_version}")
        } else if short.starts_with(&format!("{mc_version}-")) {
            short.to_string()
        } else {
            format!("{mc_version}-{short}")
        };
        let ext = if mc_version.starts_with("1.4.") {
            "universal.zip"
        } else {
            "installer.jar"
        };
        let rel = format!("net/minecraftforge/forge/{artifact}/forge-{artifact}-{ext}");
        let official = format!("{FORGE_MAVEN}/{rel}");
        (rel, mirror_urls(&official, prefer_mirror))
    } else {
        let transitional = mc_version == "1.20.1";
        let pkg = if transitional { "forge" } else { "neoforge" };
        let rel = format!("net/neoforged/{pkg}/{loader_version}/{pkg}-{loader_version}-installer.jar");
        let official = format!("{NEO_MAVEN}/{pkg}/{loader_version}/{pkg}-{loader_version}-installer.jar");
        (rel, mirror_urls(&official, prefer_mirror))
    };

    let label_title = if is_forge { "Forge" } else { "NeoForge" };
    job.report_percent(&format!("下载 {label_title} 安装包"), 79, 0, None);
    let installer_path = mc_root.join("libraries").join(&installer_rel);
    let installer_art = DownloadArtifact {
        urls: installer_urls,
        target: installer_path.clone(),
        sha1: None,
        sha256: None,
        size: None,
        verify_zip: true,
        candidates: reuse_roots
            .iter()
            .map(|r| r.join("libraries").join(&installer_rel))
            .collect(),
    };
    download_file(client, &installer_art, &job.token(), |_, _, _| {}).await?;

    job.report_percent(&format!("解析 {label_title} 安装配置"), 82, 0, None);
    let tmp_dir = mc_root
        .join("cache")
        .join(format!("forge-work-{}", uuid::Uuid::new_v4().simple()));
    fs::create_dir_all(&tmp_dir).map_err(|e| format!("创建临时目录失败: {e}"))?;

    let result = run_forge_installer_zip(
        client,
        &installer_path,
        mc_version,
        mc_root,
        base_json,
        client_jar,
        java_exe,
        &tmp_dir,
        reuse_roots,
        prefer_mirror,
        threads,
        job,
        label_title,
    )
    .await;

    let _ = fs::remove_dir_all(&tmp_dir);
    result
}

#[allow(clippy::too_many_arguments)]
async fn run_forge_installer_zip(
    client: &reqwest::Client,
    installer_jar: &Path,
    mc_version: &str,
    mc_root: &Path,
    base_json: &Value,
    client_jar: &Path,
    java_exe: &str,
    tmp_dir: &Path,
    reuse_roots: &[PathBuf],
    prefer_mirror: bool,
    threads: usize,
    job: &JobHandle,
    label_title: &str,
) -> Result<String, String> {
    let profile: Value = read_zip_json(installer_jar, "install_profile.json")?;
    let libs_dir = mc_root.join("libraries");

    // Legacy Forge format (1.7 - 1.12.2): versionInfo + install
    if let (Some(ver_info), Some(install_meta)) = (profile.get("versionInfo"), profile.get("install"))
    {
        let ver_id = safe_version_id(
            ver_info
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or("旧版 Forge 缺少版本 ID")?,
        )?;
        if let (Some(coord), Some(file_path)) = (
            install_meta.get("path").and_then(|v| v.as_str()),
            install_meta.get("filePath").and_then(|v| v.as_str()),
        ) {
            if let Some(rel) = maven_to_path(coord) {
                extract_zip_entry(installer_jar, file_path, &libs_dir.join(rel))?;
            }
        }
        let mut merged = ver_info.clone();
        if let Some(obj) = merged.as_object_mut() {
            obj.entry("inheritsFrom".to_string())
                .or_insert_with(|| json!(mc_version));
        }
        write_version_json(mc_root, &ver_id, &merged)?;
        let libs = build_library_artifacts(&merged, mc_root, reuse_roots, prefer_mirror);
        download_batch(client, libs, threads, job.token(), |_| {}).await?;
        return Ok(ver_id);
    }

    // Modern Forge / NeoForge format
    let json_entry = profile
        .get("json")
        .and_then(|v| v.as_str())
        .unwrap_or("/version.json")
        .trim_start_matches('/');
    let version_json: Value = read_zip_json(installer_jar, json_entry)?;
    let ver_id = safe_version_id(
        version_json
            .get("id")
            .and_then(|v| v.as_str())
            .ok_or("安装配置缺少版本 ID")?,
    )?;

    // Extract embedded maven/ files and data/ files from installer jar
    {
        let file = File::open(installer_jar).map_err(|e| format!("打开安装包失败: {e}"))?;
        let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("安装包不是有效 ZIP: {e}"))?;
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
            let name = entry.name().to_string();
            if entry.is_dir() || name.contains("..") {
                continue;
            }
            if let Some(rel) = name.strip_prefix("maven/") {
                let target = libs_dir.join(rel);
                if let Some(p) = target.parent() {
                    let _ = fs::create_dir_all(p);
                }
                let mut out = File::create(&target).map_err(|e| e.to_string())?;
                std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
            } else if name.starts_with("data/") {
                let target = tmp_dir.join(&name);
                if let Some(p) = target.parent() {
                    let _ = fs::create_dir_all(p);
                }
                let mut out = File::create(&target).map_err(|e| e.to_string())?;
                std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
            }
        }
    }

    // Download installer libraries + version libraries
    let mut all_libs = build_library_artifacts(&profile, mc_root, reuse_roots, prefer_mirror);
    all_libs.extend(build_library_artifacts(
        &version_json,
        mc_root,
        reuse_roots,
        prefer_mirror,
    ));
    {
        let j = job.clone();
        let lbl = format!("下载 {label_title} 支持库");
        download_batch(client, all_libs, threads, job.token(), move |p| {
            let sub = if p.total > 0 {
                ((p.bytes.saturating_mul(10) / p.total) as u32).min(10)
            } else {
                0
            };
            j.report_percent(&lbl, 83 + sub, p.speed, Some(p.remaining));
        })
        .await?;
    }

    // Prepare substitution data map for processors
    let mut data_map: HashMap<String, String> = HashMap::new();
    data_map.insert("SIDE".into(), "client".into());
    data_map.insert(
        "MINECRAFT_JAR".into(),
        client_jar.to_string_lossy().to_string(),
    );
    data_map.insert("MINECRAFT_VERSION".into(), mc_version.into());
    data_map.insert("ROOT".into(), mc_root.to_string_lossy().to_string());
    data_map.insert(
        "INSTALLER".into(),
        installer_jar.to_string_lossy().to_string(),
    );
    data_map.insert("LIBRARY_DIR".into(), libs_dir.to_string_lossy().to_string());

    if let Some(data_obj) = profile.get("data").and_then(|v| v.as_object()) {
        for (k, v) in data_obj {
            if let Some(raw) = v.get("client").and_then(|s| s.as_str()) {
                let resolved = resolve_processor_value(raw, &libs_dir, tmp_dir);
                data_map.insert(k.clone(), resolved);
            }
        }
    }

    // Execute client processors
    if let Some(processors) = profile.get("processors").and_then(|v| v.as_array()) {
        let client_procs: Vec<&Value> = processors
            .iter()
            .filter(|p| {
                p.get("sides")
                    .and_then(|s| s.as_array())
                    .map(|arr| arr.iter().any(|x| x.as_str() == Some("client")))
                    .unwrap_or(true)
            })
            .collect();

        let total_p = client_procs.len().max(1);
        for (idx, proc_def) in client_procs.iter().enumerate() {
            job.checkpoint().await?;
            job.report_percent(
                &format!("运行 {label_title} 处理器 ({}/{})", idx + 1, total_p),
                93 + ((idx * 6) / total_p) as u32,
                0,
                None,
            );

            // Check if outputs already match SHA-1
            if processor_outputs_valid(proc_def, &data_map, &libs_dir, tmp_dir) {
                continue;
            }

            let jar_coord = proc_def
                .get("jar")
                .and_then(|v| v.as_str())
                .ok_or("处理器缺少 jar 坐标")?;
            let jar_rel = maven_to_path(jar_coord).ok_or("处理器 jar 坐标无效")?;
            let jar_path = libs_dir.join(&jar_rel);

            let raw_args: Vec<String> = proc_def
                .get("args")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str())
                        .map(|s| substitute_processor_arg(s, &data_map, &libs_dir, tmp_dir))
                        .collect()
                })
                .unwrap_or_default();

            // Fast mirror shortcut for DOWNLOAD_MOJMAPS
            if jar_coord.contains("installertools")
                && raw_args.windows(2).any(|w| w[0] == "--task" && w[1] == "DOWNLOAD_MOJMAPS")
            {
                if let Some(output_path) = raw_args
                    .windows(2)
                    .find(|w| w[0] == "--output")
                    .map(|w| PathBuf::from(&w[1]))
                {
                    if let Some(mappings) = base_json
                        .get("downloads")
                        .and_then(|d| d.get("client_mappings"))
                    {
                        if let Some(url) = mappings.get("url").and_then(|v| v.as_str()) {
                            let art = DownloadArtifact {
                                urls: mirror_urls(url, prefer_mirror),
                                target: output_path,
                                sha1: mappings
                                    .get("sha1")
                                    .and_then(|v| v.as_str())
                                    .map(String::from),
                                sha256: None,
                                size: mappings.get("size").and_then(|v| v.as_u64()),
                                verify_zip: false,
                                candidates: vec![],
                            };
                            if download_file(client, &art, &job.token(), |_, _, _| {})
                                .await
                                .is_ok()
                            {
                                continue;
                            }
                        }
                    }
                }
            }

            let main_class = read_jar_main_class(&jar_path)?;
            let mut cp_entries = vec![jar_path.to_string_lossy().to_string()];
            if let Some(cp_arr) = proc_def.get("classpath").and_then(|v| v.as_array()) {
                for item in cp_arr {
                    if let Some(c) = item.as_str().and_then(maven_to_path) {
                        cp_entries.push(libs_dir.join(c).to_string_lossy().to_string());
                    }
                }
            }

            let mut cmd = tokio::process::Command::new(java_exe);
            cmd.creation_flags(CREATE_NO_WINDOW)
                .arg("-cp")
                .arg(cp_entries.join(";"))
                .arg(&main_class)
                .args(&raw_args)
                .current_dir(mc_root);

            let out = cmd
                .output()
                .await
                .map_err(|e| format!("启动 {label_title} 处理器失败: {e}"))?;
            if !out.status.success() {
                let stderr = String::from_utf8_lossy(&out.stderr);
                let stdout = String::from_utf8_lossy(&out.stdout);
                let snippet: String = format!("{stderr}\n{stdout}")
                    .lines()
                    .rev()
                    .take(8)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect::<Vec<_>>()
                    .join("\n");
                return Err(format!("{label_title} 处理器执行失败：{snippet}"));
            }
        }
    }

    write_version_json(mc_root, &ver_id, &version_json)?;
    Ok(ver_id)
}

fn resolve_processor_value(raw: &str, libs_dir: &Path, tmp_dir: &Path) -> String {
    if raw.starts_with('[') && raw.ends_with(']') {
        let coord = &raw[1..raw.len() - 1];
        if let Some(rel) = maven_to_path(coord) {
            return libs_dir.join(rel).to_string_lossy().to_string();
        }
    }
    if raw.starts_with('\'') && raw.ends_with('\'') && raw.len() >= 2 {
        return raw[1..raw.len() - 1].to_string();
    }
    if let Some(rel) = raw.strip_prefix('/') {
        return tmp_dir.join(rel).to_string_lossy().to_string();
    }
    raw.to_string()
}

fn substitute_processor_arg(
    arg: &str,
    data_map: &HashMap<String, String>,
    libs_dir: &Path,
    tmp_dir: &Path,
) -> String {
    if arg.starts_with('[') && arg.ends_with(']') {
        return resolve_processor_value(arg, libs_dir, tmp_dir);
    }
    let mut out = arg.to_string();
    for (k, v) in data_map {
        let token = format!("{{{k}}}");
        if out.contains(&token) {
            out = out.replace(&token, v);
        }
    }
    out
}

fn processor_outputs_valid(
    proc_def: &Value,
    data_map: &HashMap<String, String>,
    libs_dir: &Path,
    tmp_dir: &Path,
) -> bool {
    let Some(outputs) = proc_def.get("outputs").and_then(|v| v.as_object()) else {
        return false;
    };
    if outputs.is_empty() {
        return false;
    }
    for (k, v) in outputs {
        let path_str = substitute_processor_arg(k, data_map, libs_dir, tmp_dir);
        let expected_hash = v
            .as_str()
            .map(|s| substitute_processor_arg(s, data_map, libs_dir, tmp_dir))
            .unwrap_or_default()
            .trim_matches('\'')
            .to_lowercase();
        let path = Path::new(&path_str);
        if !path.is_file() {
            return false;
        }
        if expected_hash.len() == 40 {
            if sha1_file(path).map(|h| h != expected_hash).unwrap_or(true) {
                return false;
            }
        }
    }
    true
}

fn read_zip_json(zip_path: &Path, entry_name: &str) -> Result<Value, String> {
    let file = File::open(zip_path).map_err(|e| format!("无法打开压缩包: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("无效的压缩包: {e}"))?;
    let mut entry = archive
        .by_name(entry_name)
        .map_err(|_| format!("安装包缺少 {entry_name}"))?;
    let mut text = String::new();
    entry
        .read_to_string(&mut text)
        .map_err(|e| format!("读取 {entry_name} 失败: {e}"))?;
    serde_json::from_str(&text).map_err(|e| format!("解析 {entry_name} 失败: {e}"))
}

fn extract_zip_entry(zip_path: &Path, entry_name: &str, dest: &Path) -> Result<(), String> {
    let file = File::open(zip_path).map_err(|e| format!("无法打开压缩包: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("无效的压缩包: {e}"))?;
    let mut entry = archive
        .by_name(entry_name)
        .map_err(|_| format!("压缩包缺少 {entry_name}"))?;
    if let Some(p) = dest.parent() {
        fs::create_dir_all(p).map_err(|e| e.to_string())?;
    }
    let mut out = File::create(dest).map_err(|e| e.to_string())?;
    std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
    Ok(())
}

fn read_jar_main_class(jar_path: &Path) -> Result<String, String> {
    let file = File::open(jar_path).map_err(|e| format!("无法打开处理器 JAR: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("处理器 JAR 损坏: {e}"))?;
    let mut entry = archive
        .by_name("META-INF/MANIFEST.MF")
        .map_err(|_| "处理器 JAR 缺少 MANIFEST.MF")?;
    let mut text = String::new();
    entry.read_to_string(&mut text).map_err(|e| e.to_string())?;
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("Main-Class:") {
            let cls = rest.trim();
            if !cls.is_empty() {
                return Ok(cls.to_string());
            }
        }
    }
    Err("处理器 MANIFEST.MF 缺少 Main-Class".into())
}

#[allow(clippy::too_many_arguments)]
async fn install_optifine(
    client: &reqwest::Client,
    mc_version: &str,
    loader_version: &str,
    local_jar: Option<&Path>,
    data_root: &Path,
    mc_root: &Path,
    client_jar: &Path,
    java_exe: &str,
    _prefer_mirror: bool,
    job: &JobHandle,
) -> Result<(String, String), String> {
    let installer_jar = if let Some(p) = local_jar {
        if !p.is_file() {
            return Err("所选本地 OptiFine 安装包不存在".into());
        }
        p.to_path_buf()
    } else {
        let parts: Vec<&str> = loader_version.split_whitespace().collect();
        if parts.len() < 2 {
            return Err("请选择与游戏版本匹配的 OptiFine 版本或本地安装包".into());
        }
        let of_type = parts[0];
        let of_patch = parts[1];
        let cache_dir = data_root.join("runtime").join(".optifine-installers");
        fs::create_dir_all(&cache_dir).map_err(|e| e.to_string())?;
        let target = cache_dir.join(format!("OptiFine_{mc_version}_{of_type}_{of_patch}.jar"));
        let bmcl_url = format!("{MIRROR_HOST}/optifine/{mc_version}/{of_type}/{of_patch}");
        job.report_percent(&format!("下载 OptiFine {of_type} {of_patch}"), 80, 0, None);
        let art = DownloadArtifact {
            urls: vec![bmcl_url],
            target: target.clone(),
            sha1: None,
            sha256: None,
            size: None,
            verify_zip: true,
            candidates: vec![],
        };
        download_file(client, &art, &job.token(), |_, _, _| {}).await?;
        target
    };

    job.report_percent("安装 OptiFine（生成补丁库）", 88, 0, None);

    // Derive OptiFine version string from filename or loader_version
    let clean_of = loader_version.trim().replace(' ', "_");
    let of_ver_id = if clean_of.is_empty() {
        installer_jar
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("HD_U")
            .trim_start_matches("preview_")
            .trim_start_matches("OptiFine_")
            .trim_start_matches(&format!("{mc_version}_"))
            .to_string()
    } else {
        clean_of
    };
    let full_id = format!("{mc_version}-OptiFine_{of_ver_id}");
    let of_coord_ver = format!("{mc_version}_{of_ver_id}");
    let libs_dir = mc_root.join("libraries");
    let patched_jar = libs_dir
        .join("optifine")
        .join("OptiFine")
        .join(&of_coord_ver)
        .join(format!("OptiFine-{of_coord_ver}.jar"));
    if let Some(p) = patched_jar.parent() {
        fs::create_dir_all(p).map_err(|e| e.to_string())?;
    }

    // Run optifine.Patcher headlessly
    let out = Command::new(java_exe)
        .creation_flags(CREATE_NO_WINDOW)
        .arg("-cp")
        .arg(&installer_jar)
        .arg("optifine.Patcher")
        .arg(client_jar)
        .arg(&installer_jar)
        .arg(&patched_jar)
        .output()
        .map_err(|e| format!("运行 OptiFine 补丁工具失败: {e}"))?;

    if !out.status.success() || !patched_jar.is_file() {
        return Err(format!(
            "OptiFine 补丁生成失败：{}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }

    // Extract bundled launchwrapper-of-*.jar if present
    let mut extra_libs = vec![json!({ "name": format!("optifine:OptiFine:{of_coord_ver}") })];
    let mut main_class = "net.minecraft.launchwrapper.Launch";
    {
        if let Ok(file) = File::open(&installer_jar) {
            if let Ok(mut archive) = zip::ZipArchive::new(file) {
                for i in 0..archive.len() {
                    if let Ok(mut entry) = archive.by_index(i) {
                        let name = entry.name().to_string();
                        if name.starts_with("launchwrapper-of-") && name.ends_with(".jar") {
                            let lw_ver = name
                                .trim_start_matches("launchwrapper-of-")
                                .trim_end_matches(".jar");
                            let dest = libs_dir
                                .join("optifine")
                                .join("launchwrapper-of")
                                .join(lw_ver)
                                .join(&name);
                            if let Some(p) = dest.parent() {
                                let _ = fs::create_dir_all(p);
                            }
                            if let Ok(mut f) = File::create(&dest) {
                                let _ = std::io::copy(&mut entry, &mut f);
                                extra_libs.push(json!({
                                    "name": format!("optifine:launchwrapper-of:{lw_ver}")
                                }));
                            }
                        }
                    }
                }
            }
        }
    }
    if extra_libs.len() == 1 {
        // Older OptiFine uses standard net.minecraft:launchwrapper:1.12
        extra_libs.push(json!({ "name": "net.minecraft:launchwrapper:1.12" }));
        main_class = "net.minecraft.launchwrapper.Launch";
    }

    let profile_json = json!({
        "id": full_id,
        "inheritsFrom": mc_version,
        "type": "release",
        "mainClass": main_class,
        "arguments": {
            "game": ["--tweakClass", "optifine.OptiFineTweaker"]
        },
        "libraries": extra_libs
    });
    write_version_json(mc_root, &full_id, &profile_json)?;

    Ok((full_id, of_ver_id))
}

/// Verify an existing (external) Minecraft profile and download ONLY missing files without overwriting existing ones.
pub async fn verify_instance(
    mc_root: &Path,
    profile_id: &str,
    reuse_roots: &[PathBuf],
    prefer_mirror: bool,
    threads: usize,
    job: &JobHandle,
) -> Result<(usize, usize), String> {
    let client = make_http_client();
    let ver_path = mc_root
        .join("versions")
        .join(profile_id)
        .join(format!("{profile_id}.json"));
    let ver_json: Value = serde_json::from_str(
        &fs::read_to_string(&ver_path).map_err(|e| format!("读取版本配置失败: {e}"))?,
    )
    .map_err(|e| format!("解析版本配置失败: {e}"))?;

    let mut all_items = build_library_artifacts(&ver_json, mc_root, reuse_roots, prefer_mirror);

    // Also include parent inheritsFrom libraries + client + assets
    let base_json = if let Some(parent_id) = ver_json.get("inheritsFrom").and_then(|v| v.as_str()) {
        let p_path = mc_root
            .join("versions")
            .join(parent_id)
            .join(format!("{parent_id}.json"));
        fs::read_to_string(&p_path)
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .unwrap_or_else(|| ver_json.clone())
    } else {
        ver_json.clone()
    };

    if base_json != ver_json {
        all_items.extend(build_library_artifacts(
            &base_json,
            mc_root,
            reuse_roots,
            prefer_mirror,
        ));
    }

    if let Some(client_dl) = base_json.get("downloads").and_then(|d| d.get("client")) {
        if let Some(url) = client_dl.get("url").and_then(|v| v.as_str()) {
            let jar_id = base_json
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or(profile_id);
            all_items.push(DownloadArtifact {
                urls: mirror_urls(url, prefer_mirror),
                target: mc_root
                    .join("versions")
                    .join(jar_id)
                    .join(format!("{jar_id}.jar")),
                sha1: client_dl
                    .get("sha1")
                    .and_then(|v| v.as_str())
                    .map(String::from),
                sha256: None,
                size: client_dl.get("size").and_then(|v| v.as_u64()),
                verify_zip: true,
                candidates: vec![],
            });
        }
    }

    let mut missing = Vec::new();
    let mut kept = 0usize;
    for item in all_items {
        if item.target.is_file() && verify_artifact(&item.target, &item).is_ok() {
            kept += 1;
        } else {
            missing.push(item);
        }
    }

    if kept > 0 {
        job.update(format!("已校验 {kept} 个完整文件"), Some(10));
    }
    let repaired_files = missing.len();
    let j = job.clone();
    download_batch(&client, missing, threads, job.token(), move |p| {
        j.report_transfer(Some("修复游戏文件"), p.bytes, p.total, p.speed, Some(p.remaining));
    })
    .await?;

    // Check asset index & missing assets
    let mut repaired_assets = 0usize;
    if let Some(idx) = base_json.get("assetIndex") {
        if let (Some(idx_id), Some(idx_url)) = (
            idx.get("id").and_then(|v| v.as_str()),
            idx.get("url").and_then(|v| v.as_str()),
        ) {
            let idx_path = mc_root
                .join("assets")
                .join("indexes")
                .join(format!("{idx_id}.json"));
            if !idx_path.is_file() {
                let art = DownloadArtifact {
                    urls: mirror_urls(idx_url, prefer_mirror),
                    target: idx_path.clone(),
                    sha1: idx.get("sha1").and_then(|v| v.as_str()).map(String::from),
                    sha256: None,
                    size: idx.get("size").and_then(|v| v.as_u64()),
                    verify_zip: false,
                    candidates: vec![],
                };
                download_file(&client, &art, &job.token(), |_, _, _| {}).await?;
            }
            if let Ok(raw) = fs::read_to_string(&idx_path) {
                if let Ok(idx_val) = serde_json::from_str::<Value>(&raw) {
                    let asset_arts =
                        build_asset_artifacts(&idx_val, mc_root, reuse_roots, prefer_mirror);
                    let mut missing_assets = Vec::new();
                    for a in asset_arts {
                        if a.target.is_file() {
                            kept += 1;
                        } else {
                            missing_assets.push(a);
                        }
                    }
                    repaired_assets = missing_assets.len();
                    let j2 = job.clone();
                    download_batch(&client, missing_assets, threads, job.token(), move |p| {
                        j2.report_transfer(
                            Some("补齐游戏资源"),
                            p.bytes,
                            p.total,
                            p.speed,
                            Some(p.remaining),
                        );
                    })
                    .await?;
                }
            }
        }
    }

    Ok((repaired_files + repaired_assets, kept))
}

/// Merge a newly installed loader profile JSON (e.g. `fabric-loader-0.20.1-26.1.2`)
/// directly into an existing external version folder (`versions/<target_id>/<target_id>.json`)
/// so the instance keeps its original folder name, display name, saves, and mods.
pub fn merge_loader_profile_in_place(
    mc_root: &Path,
    target_id: &str,
    loader_profile_id: &str,
    mc_version: &str,
) -> Result<(), String> {
    if target_id.trim().is_empty()
        || loader_profile_id.trim().is_empty()
        || target_id == loader_profile_id
    {
        return Ok(());
    }

    let versions_dir = mc_root.join("versions");
    let target_dir = versions_dir.join(target_id);
    let target_json_path = target_dir.join(format!("{target_id}.json"));
    let loader_dir = versions_dir.join(loader_profile_id);
    let loader_json_path = loader_dir.join(format!("{loader_profile_id}.json"));

    let loader_raw = fs::read_to_string(&loader_json_path)
        .map_err(|e| format!("读取加载器配置失败: {e}"))?;
    let loader_val: Value =
        serde_json::from_str(&loader_raw).map_err(|e| format!("解析加载器配置失败: {e}"))?;

    let mut base_val: Value = if let Ok(raw) = fs::read_to_string(&target_json_path) {
        serde_json::from_str(&raw).map_err(|e| format!("解析原实例配置失败: {e}"))?
    } else {
        let fallback_path = versions_dir
            .join(mc_version)
            .join(format!("{mc_version}.json"));
        let raw = fs::read_to_string(&fallback_path)
            .map_err(|e| format!("读取基础版本配置失败: {e}"))?;
        serde_json::from_str(&raw).map_err(|e| format!("解析基础版本配置失败: {e}"))?
    };

    let base_obj = base_val
        .as_object_mut()
        .ok_or_else(|| "原实例配置格式无效".to_string())?;
    let loader_obj = loader_val
        .as_object()
        .ok_or_else(|| "加载器配置格式无效".to_string())?;

    // Preserve the original instance folder identity & base MC version
    base_obj.insert("id".into(), Value::String(target_id.to_string()));
    base_obj.insert("clientVersion".into(), Value::String(mc_version.to_string()));
    base_obj.remove("inheritsFrom");
    if target_dir.join(format!("{target_id}.jar")).is_file() {
        base_obj.insert("jar".into(), Value::String(target_id.to_string()));
    } else if !mc_version.is_empty() {
        base_obj.insert("jar".into(), Value::String(mc_version.to_string()));
    }

    if let Some(mc) = loader_obj.get("mainClass").and_then(|v| v.as_str()) {
        if !mc.trim().is_empty() {
            base_obj.insert("mainClass".into(), Value::String(mc.to_string()));
        }
    }

    if let Some(legacy_args) = loader_obj
        .get("minecraftArguments")
        .and_then(|v| v.as_str())
    {
        if !legacy_args.trim().is_empty() {
            base_obj.insert(
                "minecraftArguments".into(),
                Value::String(legacy_args.to_string()),
            );
        }
    }

    // Merge modern arguments.{game, jvm}
    if let Some(loader_args) = loader_obj.get("arguments").and_then(|v| v.as_object()) {
        let base_args_val = base_obj
            .entry("arguments".to_string())
            .or_insert_with(|| json!({}));
        if let Some(base_args) = base_args_val.as_object_mut() {
            for (k, v) in loader_args {
                if let Some(add_arr) = v.as_array() {
                    let entry = base_args
                        .entry(k.clone())
                        .or_insert_with(|| Value::Array(Vec::new()));
                    if let Some(existing) = entry.as_array_mut() {
                        for item in add_arr {
                            if !existing.contains(item) {
                                existing.push(item.clone());
                            }
                        }
                    } else {
                        *entry = Value::Array(add_arr.clone());
                    }
                } else {
                    base_args.insert(k.clone(), v.clone());
                }
            }
        }
    }

    // Merge libraries: loader libraries first so patched/loader classes take precedence
    if let Some(loader_libs) = loader_obj.get("libraries").and_then(|v| v.as_array()) {
        let mut merged: Vec<Value> = Vec::new();
        let mut seen_names: HashSet<String> = HashSet::new();
        for lib in loader_libs {
            if let Some(name) = lib.get("name").and_then(|v| v.as_str()) {
                if seen_names.insert(name.to_string()) {
                    merged.push(lib.clone());
                }
            } else {
                merged.push(lib.clone());
            }
        }
        if let Some(base_libs) = base_obj.get("libraries").and_then(|v| v.as_array()) {
            for lib in base_libs {
                if let Some(name) = lib.get("name").and_then(|v| v.as_str()) {
                    if seen_names.insert(name.to_string()) {
                        merged.push(lib.clone());
                    }
                } else {
                    merged.push(lib.clone());
                }
            }
        }
        base_obj.insert("libraries".into(), Value::Array(merged));
    }

    write_version_json(mc_root, target_id, &base_val)?;
    let _ = fs::remove_dir_all(&loader_dir);
    Ok(())
}

fn is_safe_folder_name(name: &str) -> bool {
    let t = name.trim();
    if t.is_empty() || t.chars().count() > 60 || t == "." || t == ".." {
        return false;
    }
    if t.ends_with('.') || t.ends_with(' ') {
        return false;
    }
    !t.chars()
        .any(|c| matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control())
}

fn link_or_copy_file(src: &Path, dst: &Path) -> Result<(), String> {
    if src == dst || !src.is_file() {
        return Ok(());
    }
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if dst.exists() {
        let _ = fs::remove_file(dst);
    }
    if fs::hard_link(src, dst).is_ok() {
        return Ok(());
    }
    fs::copy(src, dst)
        .map(|_| ())
        .map_err(|e| format!("复制游戏主程序失败: {e}"))
}

/// Materialize a newly installed game version into `versions/<target_name>/`
/// following PCL2's self-contained version folder convention (`<name>.json` + `<name>.jar`),
/// avoiding ugly internal profile IDs like `fabric-loader-0.20.1-26.1.2`.
pub fn materialize_named_profile(
    mc_root: &Path,
    target_name: &str,
    installed_profile: &str,
    mc_version: &str,
    is_vanilla: bool,
    remove_temp_vanilla: bool,
) -> Result<String, String> {
    let clean_name = target_name.trim();
    if !is_safe_folder_name(clean_name) || clean_name == installed_profile {
        return Ok(installed_profile.to_string());
    }

    let versions_dir = mc_root.join("versions");
    let target_dir = versions_dir.join(clean_name);
    if target_dir.exists() {
        return Ok(installed_profile.to_string());
    }

    let base_dir = versions_dir.join(mc_version);
    let base_jar = base_dir.join(format!("{mc_version}.jar"));
    let target_jar = target_dir.join(format!("{clean_name}.jar"));
    fs::create_dir_all(&target_dir).map_err(|e| format!("创建版本目录失败: {e}"))?;
    let _ = link_or_copy_file(&base_jar, &target_jar);

    if is_vanilla {
        let base_json_path = base_dir.join(format!("{mc_version}.json"));
        let raw = fs::read_to_string(&base_json_path)
            .map_err(|e| format!("读取原版配置失败: {e}"))?;
        let mut val: Value =
            serde_json::from_str(&raw).map_err(|e| format!("解析原版配置失败: {e}"))?;
        if let Some(obj) = val.as_object_mut() {
            obj.insert("id".into(), Value::String(clean_name.to_string()));
            obj.insert("clientVersion".into(), Value::String(mc_version.to_string()));
            if target_jar.is_file() {
                obj.insert("jar".into(), Value::String(clean_name.to_string()));
            } else {
                obj.insert("jar".into(), Value::String(mc_version.to_string()));
            }
        }
        write_version_json(mc_root, clean_name, &val)?;
    } else {
        merge_loader_profile_in_place(mc_root, clean_name, installed_profile, mc_version)?;
    }

    if remove_temp_vanilla && clean_name != mc_version {
        let _ = fs::remove_dir_all(&base_dir);
    }

    Ok(clean_name.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_loader_profile_in_place_without_renaming_instance() {
        let tmp = std::env::temp_dir().join(format!("pizza-merge-{}", uuid::Uuid::new_v4()));
        let orig_dir = tmp.join("versions").join("我的原版");
        let loader_dir = tmp.join("versions").join("fabric-loader-0.20.1-26.1.2");
        fs::create_dir_all(&orig_dir).unwrap();
        fs::create_dir_all(&loader_dir).unwrap();
        fs::write(orig_dir.join("我的原版.jar"), b"fakejar").unwrap();
        fs::write(
            orig_dir.join("我的原版.json"),
            serde_json::to_string_pretty(&json!({
                "id": "我的原版",
                "mainClass": "net.minecraft.client.main.Main",
                "arguments": { "game": ["--demo"], "jvm": ["-Xms1G"] },
                "libraries": [{ "name": "org.slf4j:slf4j-api:2.0.17" }]
            }))
            .unwrap(),
        )
        .unwrap();
        fs::write(
            loader_dir.join("fabric-loader-0.20.1-26.1.2.json"),
            serde_json::to_string_pretty(&json!({
                "id": "fabric-loader-0.20.1-26.1.2",
                "inheritsFrom": "26.1.2",
                "mainClass": "net.fabricmc.loader.impl.launch.knot.KnotClient",
                "arguments": { "jvm": ["-DFabricMcEmu=net.minecraft.client.main.Main"] },
                "libraries": [{ "name": "net.fabricmc:fabric-loader:0.20.1" }]
            }))
            .unwrap(),
        )
        .unwrap();

        merge_loader_profile_in_place(&tmp, "我的原版", "fabric-loader-0.20.1-26.1.2", "26.1.2")
            .unwrap();

        assert!(!loader_dir.exists(), "temporary loader folder should be cleaned up");
        let scanned = crate::game_dirs::scan_root(&tmp);
        assert_eq!(scanned.len(), 1);
        assert_eq!(scanned[0].name, "我的原版");
        assert_eq!(scanned[0].version, "26.1.2");
        assert_eq!(scanned[0].loader, "fabric");
        assert_eq!(scanned[0].loader_version, "0.20.1");

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn maps_bmclapi_mirror_urls_correctly() {
        let u = "https://libraries.minecraft.net/com/google/guava/guava/32.1.2-jre/guava-32.1.2-jre.jar";
        let mirrored = mirror_urls(u, true);
        assert!(mirrored[0].starts_with("https://bmclapi2.bangbang93.com/maven/com/google/guava/"));
        assert_eq!(mirrored[1], u);

        let official_first = mirror_urls(u, false);
        assert_eq!(official_first[0], u);
        assert!(official_first[1].starts_with("https://bmclapi2.bangbang93.com/maven/"));
    }

    #[test]
    fn parses_maven_metadata_xml_versions() {
        let xml = r#"<metadata><versioning><versions>
            <version>21.1.1</version>
            <version>21.1.10</version>
            <version>21.1.2-beta</version>
        </versions></versioning></metadata>"#;
        let mut vers = extract_xml_versions(xml);
        vers.sort_by(|a, b| compare_versions_desc(a, b));
        assert_eq!(vers, vec!["21.1.10", "21.1.2-beta", "21.1.1"]);
    }
}
