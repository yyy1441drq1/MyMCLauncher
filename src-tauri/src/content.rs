use crate::download::{
    atomic_rename, download_batch, download_file, make_http_client, DownloadArtifact, TransferMeter,
};
use crate::installer::{self, InstallSpec};
use crate::jobs::JobHandle;
use base64::Engine;
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, UNIX_EPOCH};

pub(crate) const MCIM_MIRROR: &str = "https://mod.mcimirror.top";
const MOD_CSV_GZ: &[u8] = include_bytes!("../../data/mod.csv.gz");
const MODPACK_CSV_GZ: &[u8] = include_bytes!("../../data/modpack.csv.gz");

// ==================== OFFLINE CHINESE DICTIONARY ====================

#[derive(Debug, Clone)]
struct DictEntry {
    wiki_id: u64,
    is_modpack: bool,
    cf_slug: String,
    mr_slug: String,
    cn_primary: String,
    cn_aliases: Vec<String>,
    en_name: String,
    abbr: String,
    abbr_lower: String,
}

struct DictDb {
    by_cf: HashMap<String, usize>,
    by_mr: HashMap<String, usize>,
    by_en_norm: HashMap<String, Option<usize>>,
    entries: Vec<DictEntry>,
}

static MOD_DB: OnceLock<DictDb> = OnceLock::new();
static PACK_DB: OnceLock<DictDb> = OnceLock::new();
static TRANSLATE_CACHE: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn translate_cache() -> &'static Mutex<HashMap<String, String>> {
    TRANSLATE_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn unescape_csv_field(value: &str) -> String {
    value.replace("\\c", ",").trim().to_string()
}

fn normalize_en_lookup_key(value: &str) -> String {
    value
        .chars()
        .filter(|c| !matches!(c, '™' | '®' | '©') && c.is_ascii_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

fn has_cjk(s: &str) -> bool {
    s.chars()
        .any(|c| ('\u{3400}'..='\u{9FFF}').contains(&c) || ('\u{F900}'..='\u{FAFF}').contains(&c))
}

fn load_dict(gz: &[u8], is_modpack: bool) -> DictDb {
    let mut dec = GzDecoder::new(gz);
    let mut raw = String::new();
    let _ = dec.read_to_string(&mut raw);

    let mut entries: Vec<DictEntry> = Vec::new();
    let mut by_cf: HashMap<String, usize> = HashMap::new();
    let mut by_mr: HashMap<String, usize> = HashMap::new();
    let mut by_en_norm: HashMap<String, Option<usize>> = HashMap::new();

    for line in raw.lines() {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let cols: Vec<&str> = line.split(',').collect();
        if cols.len() < 6 {
            continue;
        }
        let wiki_id = cols[0].trim().parse::<u64>().unwrap_or(0);
        let cf_slug = unescape_csv_field(cols[1]).to_lowercase();
        let mr_slug = unescape_csv_field(cols[2]).to_lowercase();
        let cn_raw = unescape_csv_field(cols[3]);
        let en_name = unescape_csv_field(cols[4]);
        let abbr = unescape_csv_field(cols[5]);
        let abbr_lower = abbr.to_lowercase();

        let cn_name = if has_cjk(&cn_raw) { cn_raw.as_str() } else { "" };
        if cn_name.is_empty() && wiki_id == 0 {
            continue;
        }
        let cn_aliases: Vec<String> = cn_name
            .split('/')
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty())
            .collect();
        let cn_primary = cn_name
            .split('/')
            .next()
            .unwrap_or("")
            .trim()
            .to_string();
        let has_cn_primary = !cn_primary.is_empty();

        let idx = entries.len();
        entries.push(DictEntry {
            wiki_id,
            is_modpack,
            cf_slug: cf_slug.clone(),
            mr_slug: mr_slug.clone(),
            cn_primary,
            cn_aliases,
            en_name: en_name.clone(),
            abbr,
            abbr_lower,
        });
        if !cf_slug.is_empty() {
            let replace = by_cf
                .get(&cf_slug)
                .map(|&prev| has_cn_primary && entries[prev].cn_primary.is_empty())
                .unwrap_or(true);
            if replace {
                by_cf.insert(cf_slug, idx);
            }
        }
        if !mr_slug.is_empty() {
            let replace = by_mr
                .get(&mr_slug)
                .map(|&prev| has_cn_primary && entries[prev].cn_primary.is_empty())
                .unwrap_or(true);
            if replace {
                by_mr.insert(mr_slug, idx);
            }
        }
        if !en_name.is_empty() && has_cn_primary {
            let en_key = normalize_en_lookup_key(&en_name);
            if en_key.len() >= 4 {
                by_en_norm
                    .entry(en_key)
                    .and_modify(|slot| *slot = None)
                    .or_insert(Some(idx));
            }
        }
    }

    DictDb {
        by_cf,
        by_mr,
        by_en_norm,
        entries,
    }
}

fn get_dict(kind: &str) -> Option<&'static DictDb> {
    match kind {
        "modpack" => Some(PACK_DB.get_or_init(|| load_dict(MODPACK_CSV_GZ, true))),
        "mod" | "datapack" | "shader" | "resourcepack" => {
            Some(MOD_DB.get_or_init(|| load_dict(MOD_CSV_GZ, false)))
        }
        _ => None,
    }
}

fn lookup_dict(kind: &str, platform: &str, slug: &str, raw_title: &str) -> Option<&'static DictEntry> {
    let db = get_dict(kind)?;
    let key = slug.trim().to_lowercase();
    if !key.is_empty() {
        let idx = if platform == "curseforge" {
            db.by_cf.get(&key).or_else(|| db.by_mr.get(&key))
        } else {
            db.by_mr.get(&key).or_else(|| db.by_cf.get(&key))
        };
        if let Some(&i) = idx {
            return db.entries.get(i);
        }
    }
    let en_key = normalize_en_lookup_key(raw_title);
    if en_key.len() >= 4 {
        if let Some(Some(i)) = db.by_en_norm.get(&en_key) {
            return db.entries.get(*i);
        }
    }
    None
}

pub fn expand_chinese_query(kind: &str, query: &str, platform: &str) -> String {
    let q = query.trim();
    if q.is_empty() || !has_cjk(q) {
        return q.to_string();
    }
    let Some(db) = get_dict(kind) else {
        return q.to_string();
    };
    let lower = q.to_lowercase();
    // Exact alias match first
    for entry in &db.entries {
        if entry.cn_aliases.iter().any(|a| a == &lower) {
            let slug = if platform == "curseforge" && !entry.cf_slug.is_empty() {
                &entry.cf_slug
            } else if !entry.mr_slug.is_empty() {
                &entry.mr_slug
            } else {
                &entry.en_name
            };
            if !slug.is_empty() {
                return slug.replace('-', " ");
            }
        }
    }
    // Substring match
    for entry in &db.entries {
        if entry.cn_aliases.iter().any(|a| a.contains(&lower)) || entry.abbr_lower == lower {
            if !entry.en_name.is_empty() {
                return entry.en_name.clone();
            }
        }
    }
    q.to_string()
}

pub fn is_valid_wiki_url(url: &str) -> bool {
    url.starts_with("https://www.mcmod.cn/class/")
        || url.starts_with("https://www.mcmod.cn/modpack/")
}

pub(crate) fn url_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            b' ' => out.push_str("%20"),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

// ==================== API HELPERS ====================

pub(crate) async fn modrinth_json(client: &reqwest::Client, route: &str, prefer_mirror: bool) -> Result<Value, String> {
    let official = format!("https://api.modrinth.com/v2{route}");
    let mirror = format!("{MCIM_MIRROR}/modrinth/v2{route}");
    let urls = if prefer_mirror {
        [mirror, official]
    } else {
        [official, mirror]
    };
    let mut last_err = String::from("Modrinth 请求失败");
    for u in urls {
        match client.get(&u).send().await {
            Ok(resp) if resp.status().is_success() => match resp.json::<Value>().await {
                Ok(v) => return Ok(v),
                Err(e) => last_err = e.to_string(),
            },
            Ok(resp) => last_err = format!("Modrinth HTTP {}", resp.status().as_u16()),
            Err(e) => last_err = e.to_string(),
        }
    }
    Err(last_err)
}

pub(crate) async fn curseforge_request(
    client: &reqwest::Client,
    route: &str,
    post_body: Option<Value>,
) -> Result<Value, String> {
    let api_key = std::env::var("CURSEFORGE_API_KEY").ok().filter(|s| !s.is_empty());
    let mut sources: Vec<(String, Option<String>)> = Vec::new();
    if let Some(k) = api_key {
        sources.push((format!("https://api.curseforge.com/v1{route}"), Some(k)));
    }
    sources.push((format!("{MCIM_MIRROR}/curseforge/v1{route}"), None));

    let mut last_err = String::from("CurseForge 请求失败");
    for (url, key) in sources {
        let mut req = if let Some(ref body) = post_body {
            client.post(&url).json(body)
        } else {
            client.get(&url)
        };
        if let Some(k) = key {
            req = req.header("x-api-key", k);
        }
        match req.send().await {
            Ok(resp) if resp.status().is_success() => match resp.json::<Value>().await {
                Ok(v) => return Ok(v),
                Err(e) => last_err = e.to_string(),
            },
            Ok(resp) => last_err = format!("CurseForge HTTP {}", resp.status().as_u16()),
            Err(e) => last_err = e.to_string(),
        }
    }
    Err(last_err)
}

fn curse_class_id(kind: &str) -> Option<u32> {
    match kind {
        "mod" => Some(6),
        "modpack" => Some(4471),
        "datapack" => Some(6945),
        "resourcepack" => Some(12),
        "shader" => Some(6552),
        _ => None,
    }
}

fn curse_loader_id(loader: &str) -> Option<u32> {
    match loader {
        "forge" => Some(1),
        "liteloader" => Some(3),
        "fabric" => Some(4),
        "quilt" => Some(5),
        "neoforge" => Some(6),
        _ => None,
    }
}

fn curse_loader_name(id: u64) -> Option<&'static str> {
    match id {
        1 => Some("forge"),
        3 => Some("liteloader"),
        4 => Some("fabric"),
        5 => Some("quilt"),
        6 => Some("neoforge"),
        _ => None,
    }
}

fn translate_mr_tag(slug: &str) -> Option<&'static str> {
    match slug {
        "adventure" => Some("冒险"),
        "cursed" => Some("恶搞"),
        "decoration" => Some("装饰"),
        "economy" => Some("经济"),
        "equipment" => Some("装备"),
        "food" => Some("食物"),
        "game-mechanics" => Some("机制"),
        "library" => Some("前置库"),
        "magic" => Some("魔法"),
        "management" => Some("管理"),
        "minigame" => Some("小游戏"),
        "mobs" => Some("生物"),
        "optimization" => Some("性能优化"),
        "social" => Some("服务器"),
        "storage" => Some("仓储"),
        "technology" => Some("科技"),
        "transportation" => Some("运输"),
        "utility" => Some("实用"),
        "worldgen" => Some("世界元素"),
        "challenging" => Some("硬核"),
        "combat" => Some("战斗"),
        "kitchen-sink" | "kitchen_sink" => Some("水槽包"),
        "lightweight" => Some("轻量"),
        "multiplayer" => Some("多人"),
        "quests" => Some("任务"),
        "realistic" => Some("写实风"),
        "fantasy" => Some("幻想风"),
        "vanilla-like" => Some("原版风"),
        "simplistic" => Some("简洁风"),
        "tweaks" => Some("改良"),
        "modded" => Some("兼容 Mod"),
        "16x" => Some("16x"),
        "32x" => Some("32x"),
        "64x" => Some("64x"),
        "128x" => Some("128x"),
        "256x" => Some("256x"),
        "512x+" => Some("超高清"),
        _ => None,
    }
}

fn resolve_cf_category_id(kind: &str, cat: &str) -> Option<u32> {
    match (kind, cat) {
        ("mod", "technology") => Some(412),
        ("mod", "magic") => Some(419),
        ("mod", "adventure") => Some(422),
        ("mod", "optimization") => Some(6814),
        ("mod", "utility") => Some(5191),
        ("mod", "worldgen") => Some(406),
        ("mod", "decoration") => Some(424),
        ("mod", "equipment") => Some(434),
        ("mod", "mobs") => Some(411),
        ("mod", "food") => Some(436),
        ("mod", "storage") => Some(420),
        ("mod", "transportation") => Some(414),
        ("mod", "game-mechanics") => Some(4773),
        ("mod", "library") => Some(421),
        ("mod", "social") => Some(435),
        ("modpack", "adventure") => Some(4475),
        ("modpack", "technology") => Some(4472),
        ("modpack", "magic") => Some(4473),
        ("modpack", "quests") => Some(4478),
        ("modpack", "challenging") => Some(4479),
        ("modpack", "combat") => Some(4483),
        ("modpack", "multiplayer") => Some(4484),
        ("modpack", "lightweight") => Some(4481),
        ("modpack", "optimization") => Some(5128),
        ("modpack", "kitchen-sink") => Some(4482),
        ("resourcepack", "vanilla-like") => Some(403),
        ("resourcepack", "realistic") => Some(400),
        ("resourcepack", "simplistic") | ("resourcepack", "16x") => Some(393),
        ("resourcepack", "tweaks") => Some(404),
        ("resourcepack", "modded") => Some(4465),
        ("resourcepack", "32x") => Some(394),
        ("resourcepack", "64x") => Some(395),
        ("resourcepack", "128x") => Some(396),
        ("resourcepack", "256x") => Some(397),
        ("resourcepack", "512x+") => Some(398),
        ("resourcepack", "fonts") => Some(5244),
        ("shader", "realistic") | ("shader", "semi-realistic") => Some(6553),
        ("shader", "fantasy") | ("shader", "cartoon") => Some(6554),
        ("shader", "vanilla-like") => Some(6555),
        ("datapack", "adventure") => Some(6948),
        ("datapack", "technology") => Some(6951),
        ("datapack", "magic") => Some(6952),
        ("datapack", "worldgen") => Some(6949),
        ("datapack", "utility") => Some(6953),
        ("datapack", "library") => Some(6950),
        _ => None,
    }
}

fn enrich_localized_item(item: &mut Value, kind: &str, platform: &str) {
    let slug = item
        .get("slug")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let raw_title = item
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if let Some(entry) = lookup_dict(kind, platform, &slug, &raw_title) {
        if let Some(obj) = item.as_object_mut() {
            if !entry.cn_primary.is_empty() {
                obj.insert("title".into(), json!(entry.cn_primary));
                if entry.cn_primary != raw_title && !raw_title.is_empty() {
                    obj.insert("rawTitle".into(), json!(raw_title));
                }
            }
            if !entry.abbr.is_empty() {
                obj.insert("abbr".into(), json!(entry.abbr));
            }
            if entry.wiki_id > 0 {
                let path_seg = if entry.is_modpack { "modpack" } else { "class" };
                obj.insert(
                    "wikiUrl".into(),
                    json!(format!(
                        "https://www.mcmod.cn/{path_seg}/{}.html",
                        entry.wiki_id
                    )),
                );
            }
        }
    }
}

async fn fetch_mcim_translations(
    client: &reqwest::Client,
    platform: &str,
    ids: &[String],
) -> HashMap<String, String> {
    let mut result = HashMap::new();
    if ids.is_empty() {
        return result;
    }

    let mut missing = Vec::new();
    if let Ok(cache) = translate_cache().lock() {
        for id in ids {
            let key = format!("{platform}:{id}");
            if let Some(cached) = cache.get(&key) {
                if !cached.is_empty() {
                    result.insert(id.clone(), cached.clone());
                }
            } else {
                missing.push(id.clone());
            }
        }
    }
    if missing.is_empty() {
        return result;
    }

    let (endpoint, payload) = if platform == "curseforge" {
        let modids: Vec<u64> = missing.iter().filter_map(|s| s.parse::<u64>().ok()).collect();
        if modids.is_empty() {
            return result;
        }
        ("/translate/curseforge", json!({ "modids": modids }))
    } else {
        ("/translate/modrinth", json!({ "project_ids": missing }))
    };

    let url = format!("{MCIM_MIRROR}{endpoint}");
    let Ok(resp) = client
        .post(&url)
        .timeout(Duration::from_secs(3))
        .header("accept", "application/json")
        .json(&payload)
        .send()
        .await
    else {
        return result;
    };
    if !resp.status().is_success() {
        return result;
    }
    let Ok(Value::Array(rows)) = resp.json::<Value>().await else {
        return result;
    };

    let mut returned = std::collections::HashSet::new();
    let mut to_cache: Vec<(String, String)> = Vec::new();
    for row in rows {
        let id = if platform == "curseforge" {
            row.get("modid")
                .and_then(|v| v.as_u64().map(|n| n.to_string()).or_else(|| v.as_str().map(String::from)))
                .unwrap_or_default()
        } else {
            row.get("project_id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string()
        };
        if id.is_empty() {
            continue;
        }
        let translated = row
            .get("translated")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        returned.insert(id.clone());
        to_cache.push((format!("{platform}:{id}"), translated.clone()));
        if !translated.is_empty() {
            result.insert(id, translated);
        }
    }
    for id in &missing {
        if !returned.contains(id) {
            to_cache.push((format!("{platform}:{id}"), String::new()));
        }
    }
    if let Ok(mut cache) = translate_cache().lock() {
        if cache.len() > 4000 {
            cache.clear();
        }
        for (k, v) in to_cache {
            cache.insert(k, v);
        }
    }
    result
}

async fn apply_mcim_descriptions(
    client: &reqwest::Client,
    platform: &str,
    items: &mut [Value],
) {
    let ids: Vec<String> = items
        .iter()
        .filter_map(|it| it.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(String::from))
        .collect();
    if ids.is_empty() {
        return;
    }
    let translations = fetch_mcim_translations(client, platform, &ids).await;
    if translations.is_empty() {
        return;
    }
    for item in items.iter_mut() {
        let Some(id) = item.get("id").and_then(|v| v.as_str()).map(String::from) else {
            continue;
        };
        let Some(translated) = translations.get(&id) else {
            continue;
        };
        let raw_desc = item
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if !translated.is_empty() && !has_cjk(&raw_desc) {
            if let Some(obj) = item.as_object_mut() {
                obj.insert("description".into(), json!(translated));
                if !raw_desc.is_empty() {
                    obj.insert("rawDescription".into(), json!(raw_desc));
                }
            }
        }
    }
}

// ==================== SEARCH & VERSIONS ====================

pub async fn project_search(params: &Value, prefer_mirror: bool) -> Result<Value, String> {
    let kind = params.get("type").and_then(|v| v.as_str()).unwrap_or("mod");
    let class_id = curse_class_id(kind).ok_or("项目分类无效")?;
    let platform = params
        .get("platform")
        .and_then(|v| v.as_str())
        .unwrap_or("modrinth");
    let raw_query = params
        .get("query")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .chars()
        .take(100)
        .collect::<String>();
    let version = params
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let loader = params
        .get("loader")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let sort = params.get("sort").and_then(|v| v.as_str()).unwrap_or("");
    let offset = params.get("offset").and_then(|v| v.as_u64()).unwrap_or(0);

    let mut cat_keys: Vec<String> = Vec::new();
    if let Some(arr) = params.get("categories").and_then(|v| v.as_array()) {
        for c in arr {
            if let Some(s) = c.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                cat_keys.push(s.to_string());
            }
        }
    } else if let Some(s) = params.get("category").and_then(|v| v.as_str()) {
        for part in s.split(',') {
            let t = part.trim();
            if !t.is_empty() {
                cat_keys.push(t.to_string());
            }
        }
    }

    let api_query = expand_chinese_query(kind, &raw_query, platform);
    let client = make_http_client();

    if platform == "curseforge" {
        if offset >= 10000 {
            return Ok(json!({ "total": 10000, "consumed": 0, "results": [] }));
        }
        let sort_field = match sort {
            "downloads" => "6",
            "updated" => "3",
            "newest" => "11",
            "follows" => "2",
            _ => {
                if api_query.is_empty() {
                    "6"
                } else {
                    "2"
                }
            }
        };
        let page_size = 12u64.min(10000 - offset);
        let mut qs = format!(
            "gameId=432&classId={class_id}&sortField={sort_field}&sortOrder=desc&index={offset}&pageSize={page_size}"
        );
        if !api_query.is_empty() {
            qs.push_str(&format!("&searchFilter={}", url_encode(&api_query)));
        }
        if !version.is_empty() {
            qs.push_str(&format!("&gameVersion={}", url_encode(version)));
        }
        if kind != "datapack" {
            if let Some(lid) = curse_loader_id(loader) {
                qs.push_str(&format!("&modLoaderType={lid}"));
            }
        }
        let cf_cats: Vec<u32> = cat_keys
            .iter()
            .filter_map(|k| resolve_cf_category_id(kind, k))
            .collect();
        if cf_cats.len() == 1 {
            qs.push_str(&format!("&categoryId={}", cf_cats[0]));
        } else if cf_cats.len() > 1 {
            let encoded = serde_json::to_string(&cf_cats).unwrap_or_default();
            qs.push_str(&format!("&categoryIds={}", url_encode(&encoded)));
        }

        let resp = curseforge_request(&client, &format!("/mods/search?{qs}"), None).await?;
        let data = resp
            .get("data")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let total = resp
            .get("pagination")
            .and_then(|p| p.get("totalCount"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0)
            .min(10000);
        let consumed = data.len();

        let mut results = Vec::new();
        for proj in data {
            if proj.get("classId").and_then(|v| v.as_u64()) != Some(class_id as u64) {
                continue;
            }
            let id = proj
                .get("id")
                .and_then(|v| v.as_u64())
                .map(|n| n.to_string())
                .unwrap_or_default();
            let logo = proj
                .get("logo")
                .and_then(|l| l.get("thumbnailUrl").or_else(|| l.get("url")))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let mut games = Vec::new();
            let mut loaders = Vec::new();
            if let Some(idxs) = proj.get("latestFilesIndexes").and_then(|v| v.as_array()) {
                for row in idxs {
                    if let Some(gv) = row.get("gameVersion").and_then(|v| v.as_str()) {
                        if !games.contains(&gv.to_string()) {
                            games.push(gv.to_string());
                        }
                    }
                    if let Some(ml) = row.get("modLoader").and_then(|v| v.as_u64()) {
                        if let Some(lname) = curse_loader_name(ml) {
                            if !loaders.contains(&lname.to_string()) {
                                loaders.push(lname.to_string());
                            }
                        }
                    }
                }
            }
            let mut item = json!({
                "id": id,
                "title": proj.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                "description": proj.get("summary").and_then(|v| v.as_str()).unwrap_or(""),
                "downloads": proj.get("downloadCount").and_then(|v| v.as_u64()).unwrap_or(0),
                "slug": proj.get("slug").and_then(|v| v.as_str()).unwrap_or(""),
                "icon": logo,
                "updated": proj.get("dateModified").and_then(|v| v.as_str()).unwrap_or(""),
                "published": proj.get("dateReleased").and_then(|v| v.as_str()).unwrap_or(""),
                "platform": "curseforge",
                "source": "CurseForge",
                "games": games,
                "tags": [],
                "categories": loaders,
            });
            enrich_localized_item(&mut item, kind, "curseforge");
            results.push(item);
        }
        apply_mcim_descriptions(&client, "curseforge", &mut results).await;
        return Ok(json!({ "total": total, "consumed": consumed, "results": results }));
    }

    // Modrinth v2 search
    let mut facets: Vec<Vec<String>> = vec![vec![format!("project_type:{kind}")]];
    if !version.is_empty() {
        facets.push(vec![format!("versions:{version}")]);
    }
    for c in &cat_keys {
        facets.push(vec![format!("categories:{c}")]);
    }
    if !loader.is_empty() && loader != "vanilla" && kind != "datapack" {
        facets.push(vec![format!("categories:{loader}")]);
    }
    let index = match sort {
        "downloads" | "updated" | "newest" | "follows" => sort,
        _ => {
            if api_query.is_empty() {
                "downloads"
            } else {
                "relevance"
            }
        }
    };
    let facets_json = serde_json::to_string(&facets).unwrap_or_else(|_| "[]".into());
    let route = format!(
        "/search?query={}&facets={}&limit=12&offset={offset}&index={index}",
        url_encode(&api_query),
        url_encode(&facets_json)
    );
    let data = modrinth_json(&client, &route, prefer_mirror).await?;
    let total = data.get("total_hits").and_then(|v| v.as_u64()).unwrap_or(0);
    let hits = data
        .get("hits")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let consumed = hits.len();

    let mut results = Vec::new();
    for p in hits {
        let pid = p.get("project_id").and_then(|v| v.as_str()).unwrap_or("");
        let icon = p.get("icon_url").and_then(|v| v.as_str()).unwrap_or("");
        let cats: Vec<String> = p
            .get("display_categories")
            .or_else(|| p.get("categories"))
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str())
                    .map(String::from)
                    .collect()
            })
            .unwrap_or_default();
        let tags: Vec<&str> = cats
            .iter()
            .filter_map(|c| translate_mr_tag(c.as_str()))
            .collect();
        let mut item = json!({
            "id": pid,
            "title": p.get("title").and_then(|v| v.as_str()).unwrap_or(""),
            "description": p.get("description").and_then(|v| v.as_str()).unwrap_or(""),
            "downloads": p.get("downloads").and_then(|v| v.as_u64()).unwrap_or(0),
            "slug": p.get("slug").and_then(|v| v.as_str()).unwrap_or(""),
            "icon": if icon.starts_with("https://cdn.modrinth.com/data/") { icon } else { "" },
            "updated": p.get("date_modified").and_then(|v| v.as_str()).unwrap_or(""),
            "published": p.get("date_created").and_then(|v| v.as_str()).unwrap_or(""),
            "games": p.get("versions").cloned().unwrap_or(json!([])),
            "tags": tags,
            "categories": p.get("categories").cloned().unwrap_or(json!([])),
            "platform": "modrinth",
            "source": "Modrinth",
        });
        if kind == "modpack" {
            let mut gallery = Vec::new();
            if let Some(fg) = p.get("featured_gallery").and_then(|v| v.as_str()) {
                if fg.starts_with("https://cdn.modrinth.com/") {
                    gallery.push(fg.to_string());
                }
            }
            if let Some(arr) = p.get("gallery").and_then(|v| v.as_array()) {
                for g in arr {
                    if let Some(u) = g.as_str() {
                        if u.starts_with("https://cdn.modrinth.com/")
                            && !gallery.contains(&u.to_string())
                        {
                            gallery.push(u.to_string());
                        }
                    }
                    if gallery.len() >= 3 {
                        break;
                    }
                }
            }
            if let Some(obj) = item.as_object_mut() {
                obj.insert("gallery".into(), json!(gallery));
                obj.insert(
                    "follows".into(),
                    p.get("follows").cloned().unwrap_or(json!(0)),
                );
            }
        }
        enrich_localized_item(&mut item, kind, "modrinth");
        results.push(item);
    }

    apply_mcim_descriptions(&client, "modrinth", &mut results).await;
    Ok(json!({ "total": total, "consumed": consumed, "results": results }))
}

pub async fn project_versions(params: &Value, prefer_mirror: bool) -> Result<Value, String> {
    let id = params.get("id").and_then(|v| v.as_str()).ok_or("缺少项目 ID")?;
    let kind = params.get("type").and_then(|v| v.as_str()).unwrap_or("mod");
    let platform = params
        .get("platform")
        .and_then(|v| v.as_str())
        .unwrap_or("modrinth");
    let version = params
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let loader = params
        .get("loader")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let client = make_http_client();

    if platform == "curseforge" {
        let mut qs = String::from("pageSize=50");
        if !version.is_empty() {
            qs.push_str(&format!("&gameVersion={}", url_encode(version)));
        }
        if kind == "mod" {
            if let Some(lid) = curse_loader_id(loader) {
                qs.push_str(&format!("&modLoaderType={lid}"));
            }
        }
        let resp = curseforge_request(&client, &format!("/mods/{id}/files?{qs}"), None).await?;
        let data = resp
            .get("data")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let mut out = Vec::new();
        for row in data {
            let dl_url = row.get("downloadUrl").and_then(|v| v.as_str()).unwrap_or("");
            let gvs: Vec<String> = row
                .get("gameVersions")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str())
                        .map(String::from)
                        .collect()
                })
                .unwrap_or_default();
            let games: Vec<String> = gvs
                .iter()
                .filter(|g| g.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false))
                .cloned()
                .collect();
            let loaders: Vec<String> = gvs
                .iter()
                .map(|g| g.to_lowercase())
                .filter(|g| curse_loader_id(g).is_some())
                .collect();
            let deps: Vec<String> = row
                .get("dependencies")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter(|d| d.get("relationType").and_then(|v| v.as_u64()) == Some(3))
                        .filter_map(|d| d.get("modId").and_then(|v| v.as_u64()))
                        .map(|n| n.to_string())
                        .collect()
                })
                .unwrap_or_default();
            let rel_type = match row.get("releaseType").and_then(|v| v.as_u64()) {
                Some(1) => "release",
                Some(2) => "beta",
                _ => "alpha",
            };
            out.push(json!({
                "id": row.get("id").and_then(|v| v.as_u64()).map(|n| n.to_string()).unwrap_or_default(),
                "name": row.get("displayName").and_then(|v| v.as_str()).unwrap_or(""),
                "number": row.get("displayName").or_else(|| row.get("fileName")).and_then(|v| v.as_str()).unwrap_or(""),
                "type": rel_type,
                "games": games,
                "loaders": loaders,
                "downloads": row.get("downloadCount").and_then(|v| v.as_u64()).unwrap_or(0),
                "downloadable": !dl_url.is_empty(),
                "updated": row.get("fileDate").and_then(|v| v.as_str()).unwrap_or(""),
                "source": "CurseForge",
                "dependencies": deps,
            }));
        }
        return Ok(Value::Array(out));
    }

    // Modrinth versions
    let mut query_parts = Vec::new();
    if !version.is_empty() {
        query_parts.push(format!(
            "game_versions={}",
            url_encode(&json!([version]).to_string())
        ));
    }
    if kind == "datapack" {
        query_parts.push(format!(
            "loaders={}",
            url_encode(&json!(["datapack"]).to_string())
        ));
    } else if !loader.is_empty() && kind == "mod" {
        query_parts.push(format!(
            "loaders={}",
            url_encode(&json!([loader]).to_string())
        ));
    }
    let route = if query_parts.is_empty() {
        format!("/project/{id}/version")
    } else {
        format!("/project/{id}/version?{}", query_parts.join("&"))
    };
    let mut list = modrinth_json(&client, &route, prefer_mirror)
        .await?
        .as_array()
        .cloned()
        .unwrap_or_default();
    if list.is_empty() && !version.is_empty() && matches!(kind, "datapack" | "resourcepack" | "shader") {
        let fallback_route = format!("/project/{id}/version");
        list = modrinth_json(&client, &fallback_route, prefer_mirror)
            .await?
            .as_array()
            .cloned()
            .unwrap_or_default();
    }

    let mut out = Vec::new();
    for row in list.into_iter().take(100) {
        let files_len = row
            .get("files")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);
        if files_len == 0 {
            continue;
        }
        let deps: Vec<String> = row
            .get("dependencies")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter(|d| d.get("dependency_type").and_then(|v| v.as_str()) == Some("required"))
                    .filter_map(|d| d.get("project_id").and_then(|v| v.as_str()))
                    .map(String::from)
                    .collect()
            })
            .unwrap_or_default();
        let changelog: String = row
            .get("changelog")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .chars()
            .take(4000)
            .collect();
        out.push(json!({
            "id": row.get("id").and_then(|v| v.as_str()).unwrap_or(""),
            "name": row.get("name").and_then(|v| v.as_str()).unwrap_or(""),
            "number": row.get("version_number").and_then(|v| v.as_str()).unwrap_or(""),
            "type": row.get("version_type").and_then(|v| v.as_str()).unwrap_or("release"),
            "games": row.get("game_versions").cloned().unwrap_or(json!([])),
            "loaders": row.get("loaders").cloned().unwrap_or(json!([])),
            "downloads": row.get("downloads").and_then(|v| v.as_u64()).unwrap_or(0),
            "downloadable": true,
            "updated": row.get("date_published").and_then(|v| v.as_str()).unwrap_or(""),
            "source": "Modrinth",
            "dependencies": deps,
            "changelog": changelog,
        }));
    }
    Ok(Value::Array(out))
}

fn clean_https_url(val: Option<&Value>) -> String {
    let Some(s) = val.and_then(|v| v.as_str()).map(str::trim) else {
        return String::new();
    };
    if s.starts_with("https://") || s.starts_with("http://") {
        s.chars().take(500).collect()
    } else {
        String::new()
    }
}

pub async fn project_detail(params: &Value, prefer_mirror: bool) -> Result<Value, String> {
    let id = params
        .get("id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("缺少项目 ID")?;
    let platform = params
        .get("platform")
        .and_then(|v| v.as_str())
        .unwrap_or("modrinth");
    if platform != "modrinth" {
        return Err("暂仅支持 Modrinth 项目详情".into());
    }
    let client = make_http_client();
    let encoded_id = url_encode(id);
    let proj = modrinth_json(&client, &format!("/project/{encoded_id}"), prefer_mirror).await?;
    let members = modrinth_json(&client, &format!("/project/{encoded_id}/members"), prefer_mirror)
        .await
        .ok();

    let author = members
        .as_ref()
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .find(|m| {
                    m.get("role")
                        .and_then(|r| r.as_str())
                        .map(|r| r.eq_ignore_ascii_case("owner"))
                        .unwrap_or(false)
                })
                .or_else(|| arr.first())
        })
        .and_then(|m| m.get("user"))
        .and_then(|u| u.get("username").or_else(|| u.get("name")))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let mut gallery = Vec::new();
    if let Some(arr) = proj.get("gallery").and_then(|v| v.as_array()) {
        for item in arr.iter().take(16) {
            let url = item.get("url").and_then(|v| v.as_str()).unwrap_or("");
            if !url.starts_with("https://cdn.modrinth.com/") {
                continue;
            }
            gallery.push(json!({
                "url": url,
                "title": item.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                "description": item.get("description").and_then(|v| v.as_str()).unwrap_or(""),
                "featured": item.get("featured").and_then(|v| v.as_bool()).unwrap_or(false),
            }));
        }
    }

    let body: String = proj
        .get("body")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .chars()
        .take(60_000)
        .collect();

    let license = proj
        .get("license")
        .and_then(|l| {
            l.get("id")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty() && *s != "LicenseRef-All-Rights-Reserved")
                .or_else(|| l.get("name").and_then(|v| v.as_str()))
        })
        .unwrap_or("")
        .to_string();

    Ok(json!({
        "id": proj.get("id").and_then(|v| v.as_str()).unwrap_or(id),
        "slug": proj.get("slug").and_then(|v| v.as_str()).unwrap_or(""),
        "title": proj.get("title").and_then(|v| v.as_str()).unwrap_or(""),
        "description": proj.get("description").and_then(|v| v.as_str()).unwrap_or(""),
        "body": body,
        "downloads": proj.get("downloads").and_then(|v| v.as_u64()).unwrap_or(0),
        "followers": proj.get("followers").and_then(|v| v.as_u64()).unwrap_or(0),
        "published": proj.get("published").and_then(|v| v.as_str()).unwrap_or(""),
        "updated": proj.get("updated").and_then(|v| v.as_str()).unwrap_or(""),
        "clientSide": proj.get("client_side").and_then(|v| v.as_str()).unwrap_or(""),
        "serverSide": proj.get("server_side").and_then(|v| v.as_str()).unwrap_or(""),
        "license": license,
        "loaders": proj.get("loaders").cloned().unwrap_or(json!([])),
        "gameVersions": proj.get("game_versions").cloned().unwrap_or(json!([])),
        "categories": proj.get("categories").cloned().unwrap_or(json!([])),
        "sourceUrl": clean_https_url(proj.get("source_url")),
        "issuesUrl": clean_https_url(proj.get("issues_url")),
        "wikiUrl": clean_https_url(proj.get("wiki_url")),
        "discordUrl": clean_https_url(proj.get("discord_url")),
        "author": author,
        "gallery": gallery,
    }))
}

pub async fn project_dependencies(params: &Value, prefer_mirror: bool) -> Result<Value, String> {
    let ids: Vec<String> = params
        .get("ids")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .take(12)
                .collect()
        })
        .unwrap_or_default();
    if ids.is_empty() {
        return Ok(json!([]));
    }
    let platform = params
        .get("platform")
        .and_then(|v| v.as_str())
        .unwrap_or("modrinth");
    let client = make_http_client();

    if platform == "curseforge" {
        let mod_ids: Vec<u64> = ids.iter().filter_map(|s| s.parse::<u64>().ok()).collect();
        if mod_ids.is_empty() {
            return Ok(json!([]));
        }
        let resp = curseforge_request(&client, "/mods", Some(json!({ "modIds": mod_ids }))).await?;
        let mut out = Vec::new();
        if let Some(arr) = resp.get("data").and_then(|v| v.as_array()) {
            for p in arr {
                let mut item = json!({
                    "id": p.get("id").and_then(|v| v.as_u64()).map(|n| n.to_string()).unwrap_or_default(),
                    "title": p.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                    "description": p.get("summary").and_then(|v| v.as_str()).unwrap_or(""),
                    "downloads": p.get("downloadCount").and_then(|v| v.as_u64()).unwrap_or(0),
                    "slug": p.get("slug").and_then(|v| v.as_str()).unwrap_or(""),
                    "icon": p.get("logo").and_then(|l| l.get("thumbnailUrl").or_else(|| l.get("url"))).and_then(|v| v.as_str()).unwrap_or(""),
                    "updated": p.get("dateModified").and_then(|v| v.as_str()).unwrap_or(""),
                    "platform": "curseforge",
                    "source": "CurseForge",
                    "type": "mod",
                    "tags": [],
                    "categories": [],
                });
                enrich_localized_item(&mut item, "mod", "curseforge");
                out.push(item);
            }
        }
        apply_mcim_descriptions(&client, "curseforge", &mut out).await;
        return Ok(Value::Array(out));
    }

    let route = format!(
        "/projects?ids={}",
        url_encode(&serde_json::to_string(&ids).unwrap_or_else(|_| "[]".into()))
    );
    let list = modrinth_json(&client, &route, prefer_mirror)
        .await?
        .as_array()
        .cloned()
        .unwrap_or_default();
    let mut out = Vec::new();
    for p in list {
        let ptype = p
            .get("project_type")
            .and_then(|v| v.as_str())
            .unwrap_or("mod");
        let mut item = json!({
            "id": p.get("id").and_then(|v| v.as_str()).unwrap_or(""),
            "title": p.get("title").and_then(|v| v.as_str()).unwrap_or(""),
            "description": p.get("description").and_then(|v| v.as_str()).unwrap_or(""),
            "downloads": p.get("downloads").and_then(|v| v.as_u64()).unwrap_or(0),
            "slug": p.get("slug").and_then(|v| v.as_str()).unwrap_or(""),
            "icon": p.get("icon_url").and_then(|v| v.as_str()).unwrap_or(""),
            "updated": p.get("updated").and_then(|v| v.as_str()).unwrap_or(""),
            "platform": "modrinth",
            "source": "Modrinth",
            "type": ptype,
            "tags": [],
            "categories": p.get("categories").cloned().unwrap_or(json!([])),
        });
        enrich_localized_item(&mut item, ptype, "modrinth");
        out.push(item);
    }
    apply_mcim_descriptions(&client, "modrinth", &mut out).await;
    Ok(Value::Array(out))
}

fn expand_curseforge_download_urls(raw_url: &str, prefer_mirror: bool) -> Vec<String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let mut urls = vec![trimmed.to_string()];
    let mirror = if let Some(rest) = trimmed.strip_prefix("https://edge.forgecdn.net") {
        urls.push(format!("https://mediafilez.forgecdn.net{rest}"));
        Some(format!("{MCIM_MIRROR}{rest}"))
    } else if let Some(rest) = trimmed.strip_prefix("https://mediafilez.forgecdn.net") {
        urls.push(format!("https://edge.forgecdn.net{rest}"));
        Some(format!("{MCIM_MIRROR}{rest}"))
    } else if let Some(rest) = trimmed.strip_prefix("https://media.forgecdn.net") {
        urls.push(format!("https://edge.forgecdn.net{rest}"));
        Some(format!("{MCIM_MIRROR}{rest}"))
    } else {
        None
    };
    if let Some(m) = mirror {
        if prefer_mirror {
            urls.insert(0, m);
        } else {
            urls.push(m);
        }
    }
    urls
}

fn expand_icon_candidates(url: &str) -> Vec<String> {
    let mut out = Vec::new();
    let trimmed = url.trim();
    if !trimmed.starts_with("https://") {
        return out;
    }
    out.push(trimmed.to_string());
    if let Some(rest) = trimmed.strip_prefix("https://cdn.modrinth.com") {
        out.push(format!("{MCIM_MIRROR}{rest}"));
    } else if let Some(rest) = trimmed.strip_prefix("https://mediafilez.forgecdn.net") {
        if rest.starts_with("/avatars/") {
            out.push(format!("https://media.forgecdn.net{rest}"));
        }
        out.push(format!("{MCIM_MIRROR}{rest}"));
    } else if let Some(rest) = trimmed.strip_prefix("https://media.forgecdn.net") {
        if rest.starts_with("/avatars/") {
            out.push(format!("https://mediafilez.forgecdn.net{rest}"));
        }
        out.push(format!("{MCIM_MIRROR}{rest}"));
    }
    out
}

pub async fn project_icon_data_url(
    data_root: &Path,
    url: &str,
    alternates: &[String],
) -> Result<String, String> {
    let mut raw_urls = Vec::new();
    if !url.is_empty() {
        raw_urls.push(url.to_string());
    }
    for a in alternates {
        if !a.is_empty() && !raw_urls.contains(a) {
            raw_urls.push(a.clone());
        }
    }
    if raw_urls.is_empty() {
        return Ok(String::new());
    }

    let cache_dir = data_root.join("cache").join("project-icons");
    let _ = fs::create_dir_all(&cache_dir);
    let primary_key = hex::encode(Sha256::digest(raw_urls[0].as_bytes()));
    let primary_cache = cache_dir.join(&primary_key);
    if let Ok(existing) = fs::read(&primary_cache) {
        let mime = detect_image_mime(&existing);
        if !mime.is_empty() {
            return Ok(format!(
                "data:{mime};base64,{}",
                base64::engine::general_purpose::STANDARD.encode(&existing)
            ));
        }
    }

    let mut candidates = Vec::new();
    for raw in &raw_urls {
        for expanded in expand_icon_candidates(raw) {
            if !candidates.contains(&expanded) {
                candidates.push(expanded);
            }
        }
    }

    let client = make_http_client();
    for cand in candidates {
        let Ok(resp) = client
            .get(&cand)
            .timeout(Duration::from_secs(7))
            .send()
            .await
        else {
            continue;
        };
        if !resp.status().is_success() {
            continue;
        }
        let Ok(b) = resp.bytes().await else { continue };
        if b.is_empty() || b.len() > 5 * 1024 * 1024 {
            continue;
        }
        let mime = detect_image_mime(&b);
        if !mime.is_empty() {
            let _ = fs::write(&primary_cache, &b);
            return Ok(format!(
                "data:{mime};base64,{}",
                base64::engine::general_purpose::STANDARD.encode(&b)
            ));
        }
    }
    Ok(String::new())
}

fn detect_image_mime(bytes: &[u8]) -> &'static str {
    if bytes.len() >= 8 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" {
        "image/png"
    } else if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        "image/jpeg"
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        "image/gif"
    } else if bytes.len() >= 2 && &bytes[..2] == b"BM" {
        "image/bmp"
    } else {
        ""
    }
}

// ==================== INSTALL RESOURCE & MODPACK ====================

pub async fn install_resource(
    params: &Value,
    game_dir: &Path,
    prefer_mirror: bool,
    job: &JobHandle,
) -> Result<(), String> {
    let platform = params
        .get("platform")
        .and_then(|v| v.as_str())
        .unwrap_or("modrinth");
    let kind = params.get("type").and_then(|v| v.as_str()).unwrap_or("mod");
    let project_id = params.get("id").and_then(|v| v.as_str()).ok_or("缺少项目 ID")?;
    let version_id = params
        .get("versionId")
        .and_then(|v| v.as_str())
        .ok_or("缺少版本 ID")?;

    let target_dir = match kind {
        "mod" => game_dir.join("mods"),
        "resourcepack" => game_dir.join("resourcepacks"),
        "shader" => game_dir.join("shaderpacks"),
        "datapack" => {
            let world = params
                .get("world")
                .and_then(|v| v.as_str())
                .unwrap_or("__instance__");
            if world == "__instance__" {
                game_dir.join("datapacks")
            } else {
                game_dir.join("saves").join(world).join("datapacks")
            }
        }
        _ => return Err("不支持的资源类型".into()),
    };
    fs::create_dir_all(&target_dir).map_err(|e| format!("无法创建目标目录: {e}"))?;

    let client = make_http_client();
    job.report_percent("获取资源下载信息", 10, 0, None);

    let (filename, urls, sha1, size) = if platform == "curseforge" {
        let resp = curseforge_request(
            &client,
            &format!("/mods/{project_id}/files/{version_id}"),
            None,
        )
        .await?;
        let file_obj = resp.get("data").ok_or("找不到 CurseForge 文件信息")?;
        let fname = file_obj
            .get("fileName")
            .and_then(|v| v.as_str())
            .ok_or("缺少文件名")?
            .to_string();
        let dl_url = file_obj
            .get("downloadUrl")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or("作者未允许第三方下载该文件，请前往 CurseForge 官网手动下载")?
            .to_string();
        let sha1 = file_obj
            .get("hashes")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                arr.iter()
                    .find(|h| h.get("algo").and_then(|a| a.as_u64()) == Some(1))
                    .and_then(|h| h.get("value").and_then(|v| v.as_str()))
            })
            .map(String::from);
        let size = file_obj.get("fileLength").and_then(|v| v.as_u64());
        (
            fname,
            expand_curseforge_download_urls(&dl_url, prefer_mirror),
            sha1,
            size,
        )
    } else {
        let ver = modrinth_json(&client, &format!("/version/{version_id}"), prefer_mirror).await?;
        let files = ver
            .get("files")
            .and_then(|v| v.as_array())
            .ok_or("版本没有可下载的文件")?;
        let primary = files
            .iter()
            .find(|f| f.get("primary").and_then(|v| v.as_bool()) == Some(true))
            .or_else(|| files.first())
            .ok_or("版本文件列表为空")?;
        let fname = primary
            .get("filename")
            .and_then(|v| v.as_str())
            .ok_or("缺少文件名")?
            .to_string();
        let raw_url = primary
            .get("url")
            .and_then(|v| v.as_str())
            .ok_or("缺少下载链接")?;
        let mut urls = vec![raw_url.to_string()];
        if let Some(rest) = raw_url.strip_prefix("https://cdn.modrinth.com") {
            let m = format!("{MCIM_MIRROR}{rest}");
            if prefer_mirror {
                urls.insert(0, m);
            } else {
                urls.push(m);
            }
        }
        let sha1 = primary
            .get("hashes")
            .and_then(|h| h.get("sha1"))
            .and_then(|v| v.as_str())
            .map(String::from);
        let size = primary.get("size").and_then(|v| v.as_u64());
        (fname, urls, sha1, size)
    };

    let safe_name = Path::new(&filename)
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("文件名无效")?;
    let target = target_dir.join(safe_name);
    let art = DownloadArtifact {
        urls,
        target,
        sha1,
        sha256: None,
        size,
        verify_zip: safe_name.ends_with(".jar") || safe_name.ends_with(".zip"),
        candidates: vec![],
    };

    let j = job.clone();
    let mut meter = TransferMeter::new();
    download_file(&client, &art, &job.token(), move |cur, tot, _| {
        let (speed, eta) = meter.sample(cur, tot);
        j.report_transfer(Some("正在下载资源"), cur, tot, speed, eta);
    })
    .await?;

    if let Some(old_name) = params.get("replaceFile").and_then(|v| v.as_str()) {
        let trimmed = old_name.trim();
        if !trimmed.is_empty()
            && !trimmed.contains('/')
            && !trimmed.contains('\\')
            && !trimmed.contains("..")
            && !trimmed.eq_ignore_ascii_case(safe_name)
        {
            let old_path = target_dir.join(trimmed);
            if old_path.is_file() {
                let _ = crate::toolbox::trash_path(&old_path);
            }
        }
    }

    job.report_percent("资源安装完成", 100, 0, Some(0));
    Ok(())
}

#[derive(Debug, Clone)]
pub struct InstalledPackInfo {
    pub name: String,
    pub version: String,
    pub loader: String,
    pub loader_version: String,
    pub profile: String,
    pub game_dir: PathBuf,
    pub mc_root: PathBuf,
    pub format: String,
    pub release: Option<String>,
}

/// Download an online Modrinth `.mrpack` or CurseForge `.zip` archive to local cache and return `(archive_path, release_number)`.
pub async fn download_online_pack_archive(
    platform: &str,
    project_id: &str,
    version_id: &str,
    data_root: &Path,
    prefer_mirror: bool,
    job: &JobHandle,
) -> Result<(PathBuf, Option<String>), String> {
    let client = make_http_client();
    let cache_dir = data_root.join("cache").join("packs");
    fs::create_dir_all(&cache_dir).map_err(|e| e.to_string())?;
    job.report_percent("获取整合包信息", 3, 0, None);

    let (pack_file, urls, sha1, size, release_num) = if platform == "curseforge" {
        let resp = curseforge_request(
            &client,
            &format!("/mods/{project_id}/files/{version_id}"),
            None,
        )
        .await?;
        let file_obj = resp.get("data").ok_or("找不到 CurseForge 整合包文件")?;
        let fname = file_obj
            .get("fileName")
            .and_then(|v| v.as_str())
            .unwrap_or("modpack.zip");
        let display = file_obj
            .get("displayName")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(String::from);
        let dl_url = file_obj
            .get("downloadUrl")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or("该 CurseForge 整合包不支持第三方直接下载")?
            .to_string();
        let sha1 = file_obj
            .get("hashes")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                arr.iter()
                    .find(|h| h.get("algo").and_then(|a| a.as_u64()) == Some(1))
                    .and_then(|h| h.get("value").and_then(|v| v.as_str()))
            })
            .map(String::from);
        let size = file_obj.get("fileLength").and_then(|v| v.as_u64());
        (
            cache_dir.join(format!("cf-{version_id}-{fname}")),
            expand_curseforge_download_urls(&dl_url, prefer_mirror),
            sha1,
            size,
            display,
        )
    } else {
        let ver = modrinth_json(&client, &format!("/version/{version_id}"), prefer_mirror).await?;
        let release_num = ver
            .get("version_number")
            .and_then(|v| v.as_str())
            .or_else(|| ver.get("name").and_then(|v| v.as_str()))
            .filter(|s| !s.is_empty())
            .map(String::from);
        let files = ver
            .get("files")
            .and_then(|v| v.as_array())
            .ok_or("整合包缺少文件")?;
        let primary = files
            .iter()
            .find(|f| f.get("primary").and_then(|v| v.as_bool()) == Some(true))
            .or_else(|| files.first())
            .ok_or("整合包文件列表为空")?;
        let fname = primary
            .get("filename")
            .and_then(|v| v.as_str())
            .unwrap_or("pack.mrpack");
        let raw_url = primary
            .get("url")
            .and_then(|v| v.as_str())
            .ok_or("缺少下载链接")?;
        let mut urls = vec![raw_url.to_string()];
        if let Some(rest) = raw_url.strip_prefix("https://cdn.modrinth.com") {
            let m = format!("{MCIM_MIRROR}{rest}");
            if prefer_mirror {
                urls.insert(0, m);
            } else {
                urls.push(m);
            }
        }
        let sha1 = primary
            .get("hashes")
            .and_then(|h| h.get("sha1"))
            .and_then(|v| v.as_str())
            .map(String::from);
        let size = primary.get("size").and_then(|v| v.as_u64());
        (
            cache_dir.join(format!("mr-{version_id}-{fname}")),
            urls,
            sha1,
            size,
            release_num,
        )
    };

    let art = DownloadArtifact {
        urls,
        target: pack_file.clone(),
        sha1,
        sha256: None,
        size,
        verify_zip: true,
        candidates: vec![],
    };
    let j = job.clone();
    let mut meter = TransferMeter::new();
    download_file(&client, &art, &job.token(), move |cur, tot, _| {
        let (speed, eta) = meter.sample(cur, tot);
        j.report_transfer(Some("下载整合包文件"), cur, tot, speed, eta);
    })
    .await?;
    Ok((pack_file, release_num))
}

/// Download a Modrinth `.mrpack` or CurseForge `.zip` modpack archive to cache and install it as a new instance.
#[allow(clippy::too_many_arguments)]
pub async fn install_online_modpack(
    platform: &str,
    project_id: &str,
    version_id: &str,
    name_hint: &str,
    instance_id: &str,
    data_root: &Path,
    target_dir: Option<&Path>,
    reuse_roots: &[PathBuf],
    prefer_mirror: bool,
    threads: usize,
    java_override: &str,
    job: &JobHandle,
) -> Result<InstalledPackInfo, String> {
    let (pack_file, release_num) = download_online_pack_archive(
        platform,
        project_id,
        version_id,
        data_root,
        prefer_mirror,
        job,
    )
    .await?;

    let mut info = install_pack_archive(
        &pack_file,
        name_hint,
        instance_id,
        data_root,
        target_dir,
        reuse_roots,
        prefer_mirror,
        threads,
        java_override,
        job,
    )
    .await?;
    if info.release.is_none() {
        info.release = release_num;
    }
    Ok(info)
}

/// Inspect a local `.mrpack` or CurseForge `.zip` pack file and return preview metadata.
pub fn inspect_pack_file(path: &Path) -> Result<Value, String> {
    let file = File::open(path).map_err(|e| format!("无法打开整合包文件: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("不是有效的 ZIP/mrpack 压缩包: {e}"))?;

    let fallback_name = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("整合包")
        .to_string();

    if let Ok(mut entry) = archive.by_name("modrinth.index.json") {
        let mut text = String::new();
        entry.read_to_string(&mut text).map_err(|e| e.to_string())?;
        let idx: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        let deps = idx.get("dependencies").and_then(|v| v.as_object());
        let mc = deps
            .and_then(|d| d.get("minecraft"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let (loader, loader_ver) = extract_mrpack_loader(deps);
        let name = idx
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or(&fallback_name)
            .to_string();
        let release = idx
            .get("versionId")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(String::from);
        let file_count = idx
            .get("files")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);
        return Ok(json!({
            "id": uuid::Uuid::new_v4().to_string(),
            "path": path.to_string_lossy(),
            "format": "mrpack",
            "name": name,
            "release": release,
            "version": mc,
            "loader": loader,
            "loaderVersion": loader_ver,
            "fileCount": file_count,
        }));
    }

    if let Ok(mut entry) = archive.by_name("manifest.json") {
        let mut text = String::new();
        entry.read_to_string(&mut text).map_err(|e| e.to_string())?;
        let mf: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        let mc = mf
            .get("minecraft")
            .and_then(|m| m.get("version"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let (loader, loader_ver) = extract_cfpack_loader(&mf);
        let name = mf
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or(&fallback_name)
            .to_string();
        let release = mf
            .get("version")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(String::from);
        let file_count = mf
            .get("files")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);
        return Ok(json!({
            "id": uuid::Uuid::new_v4().to_string(),
            "path": path.to_string_lossy(),
            "format": "curseforge",
            "name": name,
            "release": release,
            "version": mc,
            "loader": loader,
            "loaderVersion": loader_ver,
            "fileCount": file_count,
        }));
    }

    Err("无法识别的整合包格式（需要 modrinth.index.json 或 CurseForge manifest.json）".into())
}

fn extract_mrpack_loader(deps: Option<&serde_json::Map<String, Value>>) -> (String, String) {
    let Some(d) = deps else {
        return ("vanilla".into(), String::new());
    };
    for (k, loader) in [
        ("fabric-loader", "fabric"),
        ("quilt-loader", "quilt"),
        ("neoforge", "neoforge"),
        ("forge", "forge"),
    ] {
        if let Some(v) = d.get(k).and_then(|x| x.as_str()) {
            return (loader.into(), v.to_string());
        }
    }
    ("vanilla".into(), String::new())
}

fn extract_cfpack_loader(mf: &Value) -> (String, String) {
    if let Some(arr) = mf
        .get("minecraft")
        .and_then(|m| m.get("modLoaders"))
        .and_then(|v| v.as_array())
    {
        let primary = arr
            .iter()
            .find(|l| l.get("primary").and_then(|v| v.as_bool()) == Some(true))
            .or_else(|| arr.first());
        if let Some(id) = primary.and_then(|l| l.get("id")).and_then(|v| v.as_str()) {
            for (prefix, loader) in [
                ("neoforge-", "neoforge"),
                ("forge-", "forge"),
                ("fabric-", "fabric"),
                ("quilt-", "quilt"),
            ] {
                if let Some(ver) = id.strip_prefix(prefix) {
                    return (loader.into(), ver.to_string());
                }
            }
        }
    }
    ("vanilla".into(), String::new())
}

#[allow(clippy::too_many_arguments)]
pub async fn install_pack_archive(
    archive_path: &Path,
    name_hint: &str,
    instance_id: &str,
    data_root: &Path,
    target_dir: Option<&Path>,
    reuse_roots: &[PathBuf],
    prefer_mirror: bool,
    threads: usize,
    java_override: &str,
    job: &JobHandle,
) -> Result<InstalledPackInfo, String> {
    let meta = inspect_pack_file(archive_path)?;
    let format = meta.get("format").and_then(|v| v.as_str()).unwrap_or("");
    let pack_name = if !name_hint.trim().is_empty() {
        name_hint.trim().to_string()
    } else {
        meta.get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("整合包")
            .to_string()
    };
    let mc_version = meta
        .get("version")
        .and_then(|v| v.as_str())
        .ok_or("整合包缺少 Minecraft 版本")?
        .to_string();
    let loader = meta
        .get("loader")
        .and_then(|v| v.as_str())
        .unwrap_or("vanilla")
        .to_string();
    let loader_ver = meta
        .get("loaderVersion")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    // Step 1: Install Minecraft + Mod Loader
    let spec = InstallSpec {
        version: mc_version.clone(),
        loader: loader.clone(),
        loader_version: loader_ver.clone(),
        dir_path: target_dir.map(|p| p.to_path_buf()),
        java_override: java_override.to_string(),
        optifine_file: None,
    };
    let installed =
        installer::install_game(&spec, data_root, reuse_roots, prefer_mirror, threads, job).await?;

    let mc_root = target_dir
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| data_root.join("runtime"));
    let game_dir = if let Some(td) = target_dir {
        td.join("versions").join(&installed.profile)
    } else {
        data_root.join("instances").join(instance_id)
    };
    let created_game_dir = !game_dir.exists();
    fs::create_dir_all(&game_dir).map_err(|e| e.to_string())?;
    let cleanup_new_dir_on_cancel = |err: String| -> String {
        if err == "__CANCELLED__" && created_game_dir && !job.token().should_keep_partial() {
            let _ = fs::remove_dir_all(&game_dir);
        }
        err
    };

    // Step 2: Download modpack files
    let client = make_http_client();
    let mut downloads: Vec<DownloadArtifact> = Vec::new();
    let mut override_prefixes: Vec<String> = vec!["overrides/".into(), "client-overrides/".into()];

    if format == "mrpack" {
        let idx: Value = {
            let f = File::open(archive_path).map_err(|e| e.to_string())?;
            let mut z = zip::ZipArchive::new(f).map_err(|e| e.to_string())?;
            let mut e = z.by_name("modrinth.index.json").map_err(|e| e.to_string())?;
            let mut s = String::new();
            e.read_to_string(&mut s).map_err(|e| e.to_string())?;
            serde_json::from_str(&s).map_err(|e| e.to_string())?
        };
        if let Some(files) = idx.get("files").and_then(|v| v.as_array()) {
            for f in files {
                if f.get("env")
                    .and_then(|e| e.get("client"))
                    .and_then(|v| v.as_str())
                    == Some("unsupported")
                {
                    continue;
                }
                let Some(rel) = f.get("path").and_then(|v| v.as_str()) else {
                    continue;
                };
                if rel.contains("..") || Path::new(rel).is_absolute() {
                    continue;
                }
                let mut urls: Vec<String> = f
                    .get("downloads")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|u| u.as_str().map(String::from))
                            .collect()
                    })
                    .unwrap_or_default();
                if urls.is_empty() {
                    continue;
                }
                if let Some(first) = urls.first().cloned() {
                    if let Some(rest) = first.strip_prefix("https://cdn.modrinth.com") {
                        let m = format!("{MCIM_MIRROR}{rest}");
                        if prefer_mirror {
                            urls.insert(0, m);
                        } else {
                            urls.push(m);
                        }
                    }
                }
                downloads.push(DownloadArtifact {
                    urls,
                    target: game_dir.join(rel),
                    sha1: f
                        .get("hashes")
                        .and_then(|h| h.get("sha1"))
                        .and_then(|v| v.as_str())
                        .map(String::from),
                    sha256: None,
                    size: f.get("fileSize").and_then(|v| v.as_u64()),
                    verify_zip: false,
                    candidates: vec![],
                });
            }
        }
    } else if format == "curseforge" {
        let mf: Value = {
            let f = File::open(archive_path).map_err(|e| e.to_string())?;
            let mut z = zip::ZipArchive::new(f).map_err(|e| e.to_string())?;
            let mut e = z.by_name("manifest.json").map_err(|e| e.to_string())?;
            let mut s = String::new();
            e.read_to_string(&mut s).map_err(|e| e.to_string())?;
            serde_json::from_str(&s).map_err(|e| e.to_string())?
        };
        if let Some(ov) = mf.get("overrides").and_then(|v| v.as_str()) {
            let trimmed = ov.trim_matches('/');
            if !trimmed.is_empty() {
                override_prefixes = vec![format!("{trimmed}/")];
            }
        }
        let file_ids: Vec<u64> = mf
            .get("files")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter(|r| r.get("required").and_then(|v| v.as_bool()).unwrap_or(true))
                    .filter_map(|r| r.get("fileID").and_then(|v| v.as_u64()))
                    .collect()
            })
            .unwrap_or_default();

        if !file_ids.is_empty() {
            job.report_percent("解析 CurseForge 整合包文件列表", 65, 0, None);
            for chunk in file_ids.chunks(80) {
                let resp = curseforge_request(
                    &client,
                    "/mods/files",
                    Some(json!({ "fileIds": chunk })),
                )
                .await?;
                if let Some(arr) = resp.get("data").and_then(|v| v.as_array()) {
                    for row in arr {
                        let Some(fname) = row.get("fileName").and_then(|v| v.as_str()) else {
                            continue;
                        };
                        let dl_url = row
                            .get("downloadUrl")
                            .and_then(|v| v.as_str())
                            .map(String::from)
                            .or_else(|| {
                                let fid = row.get("id").and_then(|v| v.as_u64())?;
                                let hi = fid / 1000;
                                let lo = fid % 1000;
                                Some(format!(
                                    "https://edge.forgecdn.net/files/{hi}/{lo}/{}",
                                    url_encode(fname)
                                ))
                            });
                        let Some(url) = dl_url else { continue };
                        let folder = if fname.ends_with(".jar") {
                            "mods"
                        } else {
                            "resourcepacks"
                        };
                        let sha1 = row
                            .get("hashes")
                            .and_then(|v| v.as_array())
                            .and_then(|h| {
                                h.iter()
                                    .find(|x| x.get("algo").and_then(|a| a.as_u64()) == Some(1))
                                    .and_then(|x| x.get("value").and_then(|v| v.as_str()))
                            })
                            .map(String::from);
                        downloads.push(DownloadArtifact {
                            urls: expand_curseforge_download_urls(&url, prefer_mirror),
                            target: game_dir.join(folder).join(fname),
                            sha1,
                            sha256: None,
                            size: row.get("fileLength").and_then(|v| v.as_u64()),
                            verify_zip: false,
                            candidates: vec![],
                        });
                    }
                }
            }
        }
    }

    let download_records: Vec<(PathBuf, Option<String>, Option<u64>)> = downloads
        .iter()
        .map(|a| (a.target.clone(), a.sha1.clone(), a.size))
        .collect();

    if !downloads.is_empty() {
        let j = job.clone();
        download_batch(&client, downloads, threads, job.token(), move |p| {
            j.report_transfer(
                Some("下载整合包文件"),
                p.bytes,
                p.total,
                p.speed,
                p.eta_secs,
            );
        })
        .await
        .map_err(&cleanup_new_dir_on_cancel)?;
    }

    // Step 3: Extract overrides/ and client-overrides/ & record managed manifest
    job.checkpoint()
        .await
        .map_err(&cleanup_new_dir_on_cancel)?;
    job.report_percent("解压整合包覆盖文件", 96, 0, None);
    let mut managed_entries: Vec<crate::pack_update::ManagedFileEntry> = Vec::new();
    for (target, known_sha1, known_size) in &download_records {
        if let Ok(rel) = target.strip_prefix(&game_dir) {
            let rel_s = rel.to_string_lossy().replace('\\', "/");
            if !crate::pack_update::is_user_protected_path(&rel_s) {
                let sha1 = known_sha1
                    .clone()
                    .or_else(|| crate::pack_update::sha1_file_hex(target))
                    .unwrap_or_default();
                let size = fs::metadata(target).map(|m| m.len()).unwrap_or(known_size.unwrap_or(0));
                managed_entries.push(crate::pack_update::ManagedFileEntry {
                    path: rel_s,
                    sha1,
                    size,
                    source: "index".into(),
                    project_id: None,
                    file_id: None,
                    required: true,
                });
            }
        }
    }
    {
        let f = File::open(archive_path).map_err(|e| e.to_string())?;
        let mut archive = zip::ZipArchive::new(f).map_err(|e| e.to_string())?;
        for i in 0..archive.len() {
            if job.token().is_cancelled() {
                return Err(cleanup_new_dir_on_cancel("__CANCELLED__".into()));
            }
            let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
            if entry.is_dir() {
                continue;
            }
            let name = entry.name().replace('\\', "/");
            for prefix in &override_prefixes {
                if let Some(rel) = name.strip_prefix(prefix.as_str()) {
                    if rel.is_empty() || rel.contains("..") || Path::new(rel).is_absolute() {
                        continue;
                    }
                    let dest = game_dir.join(rel);
                    if let Some(p) = dest.parent() {
                        let _ = fs::create_dir_all(p);
                    }
                    let mut out = File::create(&dest).map_err(|e| e.to_string())?;
                    std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
                    drop(out);
                    if !crate::pack_update::is_user_protected_path(rel) {
                        if let Some(sha1) = crate::pack_update::sha1_file_hex(&dest) {
                            let size = fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
                            managed_entries.retain(|m| !m.path.eq_ignore_ascii_case(rel));
                            managed_entries.push(crate::pack_update::ManagedFileEntry {
                                path: rel.to_string(),
                                sha1,
                                size,
                                source: "override".into(),
                                project_id: None,
                                file_id: None,
                                required: false,
                            });
                        }
                    }
                }
            }
        }
    }
    let release = meta
        .get("release")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(String::from);
    let _ = crate::pack_update::save_pack_manifest(
        &game_dir,
        &crate::pack_update::PackManifestFile {
            schema: 1,
            release_id: release.clone(),
            files: managed_entries,
        },
    );

    job.report_percent("整合包安装完成", 100, 0, Some(0));
    Ok(InstalledPackInfo {
        name: pack_name,
        version: mc_version,
        loader,
        loader_version: installed.loader_version,
        profile: installed.profile,
        game_dir,
        mc_root,
        format: format.to_string(),
        release,
    })
}

// ==================== PUBLIC SERVERS (MODRINTH V3) ====================

pub async fn search_public_servers(params: &Value) -> Result<Value, String> {
    let query = params
        .get("query")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .chars()
        .take(100)
        .collect::<String>();
    let version = params.get("version").and_then(|v| v.as_str()).unwrap_or("");
    let category = params.get("category").and_then(|v| v.as_str()).unwrap_or("");
    let offset = params.get("offset").and_then(|v| v.as_u64()).unwrap_or(0).min(10000);

    let mut filters = vec!["project_types = minecraft_java_server".to_string()];
    if !version.is_empty() {
        filters.push(format!("game_versions IN [{}]", json!(version)));
    }
    if matches!(category, "smp" | "pvp" | "skyblock" | "minigames" | "technical") {
        filters.push(format!("categories IN [{}]", json!(category)));
    }
    let index = if query.is_empty() {
        "minecraft_java_server.verified_plays_2w"
    } else {
        "relevance"
    };
    let url = format!(
        "https://api.modrinth.com/v3/search?limit=16&offset={offset}&query={}&index={index}&new_filters={}",
        url_encode(&query),
        url_encode(&filters.join(" AND "))
    );
    let client = make_http_client();
    let data: Value = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("公开服目录请求失败: {e}"))?
        .json()
        .await
        .map_err(|e| format!("解析公开服目录失败: {e}"))?;

    let hits = data
        .get("hits")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let total = data.get("total_hits").and_then(|v| v.as_u64()).unwrap_or(0);
    let next = if !hits.is_empty() && offset + (hits.len() as u64) < total {
        Some(offset + hits.len() as u64)
    } else {
        None
    };

    let results: Vec<Value> = hits.iter().filter_map(map_public_server).collect();
    Ok(json!({ "results": results, "next": next }))
}

fn map_public_server(row: &Value) -> Option<Value> {
    let srv = row.get("minecraft_java_server")?;
    let content = srv.get("content")?;
    let kind = content.get("kind").and_then(|v| v.as_str())?;
    if kind != "vanilla" && kind != "modpack" {
        return None;
    }
    let id = row
        .get("id")
        .or_else(|| row.get("project_id"))
        .and_then(|v| v.as_str())?;
    let addr = srv.get("address").and_then(|v| v.as_str())?;
    let slug = row.get("slug").and_then(|v| v.as_str()).unwrap_or(id);
    let ping = srv.get("ping").and_then(|p| p.get("data"));
    let games = if kind == "vanilla" {
        content.get("supported_game_versions")
    } else {
        row.get("game_versions")
    }
    .cloned()
    .unwrap_or(json!([]));
    let pack = if kind == "modpack" {
        json!({
            "project": content.get("project_id").and_then(|v| v.as_str()).unwrap_or(""),
            "version": content.get("version_id").and_then(|v| v.as_str()).unwrap_or(""),
            "name": content.get("project_name").and_then(|v| v.as_str()).unwrap_or(""),
        })
    } else {
        Value::Null
    };
    Some(json!({
        "id": id,
        "slug": slug,
        "url": format!("https://modrinth.com/server/{slug}"),
        "address": addr,
        "kind": kind,
        "name": row.get("name").or_else(|| row.get("title")).and_then(|v| v.as_str()).unwrap_or(id),
        "summary": row.get("summary").and_then(|v| v.as_str()).unwrap_or(""),
        "icon": row.get("icon_url").and_then(|v| v.as_str()).unwrap_or(""),
        "online": ping.and_then(|d| d.get("players_online")).cloned().unwrap_or(Value::Null),
        "max": ping.and_then(|d| d.get("players_max")).cloned().unwrap_or(Value::Null),
        "games": games,
        "recommended": content.get("recommended_game_version").and_then(|v| v.as_str()).unwrap_or(""),
        "pack": pack,
    }))
}

pub async fn public_server_details(id: &str, prefer_mirror: bool) -> Result<Value, String> {
    let client = make_http_client();
    let raw: Value = client
        .get(format!("https://api.modrinth.com/v3/project/{id}"))
        .send()
        .await
        .map_err(|e| format!("获取服务器详情失败: {e}"))?
        .json()
        .await
        .map_err(|e| format!("解析服务器详情失败: {e}"))?;

    let mut server = map_public_server(&raw).ok_or("该服务器已从目录下架")?;
    let kind = server.get("kind").and_then(|v| v.as_str()).unwrap_or("vanilla");
    if kind == "vanilla" {
        let ver = server
            .get("recommended")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                server
                    .get("games")
                    .and_then(|g| g.as_array())
                    .and_then(|a| a.first())
                    .and_then(|v| v.as_str())
            })
            .unwrap_or("")
            .to_string();
        if let Some(obj) = server.as_object_mut() {
            obj.insert("version".into(), json!(ver));
            obj.insert("loader".into(), json!("vanilla"));
            obj.insert("release".into(), json!(""));
        }
        return Ok(server);
    }

    let pack_ver_id = server
        .get("pack")
        .and_then(|p| p.get("version"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if let Ok(ver_obj) = modrinth_json(&client, &format!("/version/{pack_ver_id}"), prefer_mirror).await {
        let mc_ver = ver_obj
            .get("game_versions")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let ldr = ver_obj
            .get("loaders")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|v| v.as_str())
            .unwrap_or("fabric")
            .to_string();
        let rel = ver_obj
            .get("name")
            .or_else(|| ver_obj.get("version_number"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if let Some(obj) = server.as_object_mut() {
            obj.insert("version".into(), json!(mc_ver));
            obj.insert("loader".into(), json!(ldr));
            obj.insert("release".into(), json!(rel));
        }
    }
    Ok(server)
}

// ==================== INSTANCE FILES, MOD METADATA & ARTWORK ====================

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceFileItem {
    pub name: String,
    pub size: u64,
    pub mtime_ms: u64,
    pub enabled: bool,
}

pub fn subfolder_for_type(kind: &str) -> Result<&'static str, String> {
    match kind {
        "mod" => Ok("mods"),
        "resourcepack" => Ok("resourcepacks"),
        "shader" => Ok("shaderpacks"),
        "saves" => Ok("saves"),
        "screenshots" => Ok("screenshots"),
        "crash-reports" => Ok("crash-reports"),
        "root" => Ok(""),
        _ => Err("未知实例文件夹".into()),
    }
}

fn matches_file_ext(kind: &str, name: &str) -> bool {
    let lower = name.to_lowercase();
    match kind {
        "mod" => lower.ends_with(".jar") || lower.ends_with(".jar.disabled"),
        "resourcepack" | "shader" => lower.ends_with(".zip") || lower.ends_with(".zip.disabled"),
        _ => false,
    }
}

pub fn list_instance_files(game_dir: &Path, kind: &str) -> Result<Vec<InstanceFileItem>, String> {
    let sub = subfolder_for_type(kind)?;
    let dir = game_dir.join(sub);
    let Ok(entries) = fs::read_dir(&dir) else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if !matches_file_ext(kind, &name) {
            continue;
        }
        let meta = entry.metadata().ok();
        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let mtime_ms = meta
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let enabled = !name.to_lowercase().ends_with(".disabled");
        out.push(InstanceFileItem {
            name,
            size,
            mtime_ms,
            enabled,
        });
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(out)
}

pub(crate) fn has_cjk_text(s: &str) -> bool {
    has_cjk(s)
}

pub(crate) fn lookup_local_mod_cn_title(id: &str, name: &str) -> Option<String> {
    if has_cjk(name) {
        return None;
    }
    let db = get_dict("mod")?;
    let try_entry = |entry: &DictEntry| {
        if !entry.cn_primary.is_empty() {
            Some(entry.cn_primary.clone())
        } else {
            None
        }
    };
    let clean_id = id.trim().to_lowercase();
    if clean_id.len() >= 3 {
        if let Some(entry) = lookup_dict("mod", "modrinth", &clean_id, name) {
            if let Some(cn) = try_entry(entry) {
                return Some(cn);
            }
        }
        if clean_id.contains('_') {
            let hyphen = clean_id.replace('_', "-");
            if let Some(entry) = lookup_dict("mod", "modrinth", &hyphen, name) {
                if let Some(cn) = try_entry(entry) {
                    return Some(cn);
                }
            }
        }
    } else if let Some(entry) = lookup_dict("mod", "modrinth", "", name) {
        if let Some(cn) = try_entry(entry) {
            return Some(cn);
        }
    }
    let id_norm = normalize_en_lookup_key(&clean_id);
    if id_norm.len() >= 4 {
        if let Some(Some(idx)) = db.by_en_norm.get(&id_norm) {
            if let Some(entry) = db.entries.get(*idx) {
                if let Some(cn) = try_entry(entry) {
                    return Some(cn);
                }
            }
        }
    }
    None
}

fn make_mod_meta(
    id: &str,
    name: &str,
    version: &str,
    desc: &str,
    loader: &str,
    provides: Option<Vec<String>>,
) -> Value {
    let cn_title = lookup_local_mod_cn_title(id, name);
    let mut obj = serde_json::Map::new();
    obj.insert("id".into(), json!(id));
    obj.insert("title".into(), json!(name));
    obj.insert("name".into(), json!(name));
    if let Some(cn) = cn_title {
        obj.insert("cnTitle".into(), json!(cn));
    }
    obj.insert("version".into(), json!(version));
    obj.insert("description".into(), json!(desc));
    if !loader.is_empty() {
        obj.insert("loader".into(), json!(loader));
    }
    if let Some(p) = provides {
        obj.insert("provides".into(), json!(p));
    }
    Value::Object(obj)
}

const MOD_META_CACHE_FILE: &str = "mod-meta-v2.json";

fn mod_meta_cache_key(dir_prefix: &str, f: &InstanceFileItem) -> String {
    let base_name = f
        .name
        .strip_suffix(".disabled")
        .or_else(|| f.name.strip_suffix(".DISABLED"))
        .unwrap_or(&f.name);
    format!("{dir_prefix}|{base_name}|{}|{}", f.size, f.mtime_ms)
}

pub fn attach_cached_mod_metadata(
    mods_dir: &Path,
    files: &[InstanceFileItem],
    data_root: &Path,
) -> Vec<Value> {
    let cache_path = data_root.join("cache").join(MOD_META_CACHE_FILE);
    let cache: HashMap<String, Vec<Value>> = fs::read_to_string(&cache_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let dir_prefix = mods_dir
        .to_string_lossy()
        .replace('/', "\\")
        .to_ascii_lowercase();
    let mut out = Vec::with_capacity(files.len());
    for f in files {
        let key = mod_meta_cache_key(&dir_prefix, f);
        if let Some(hit) = cache.get(&key) {
            out.push(json!({
                "name": f.name,
                "size": f.size,
                "mtimeMs": f.mtime_ms,
                "enabled": f.enabled,
                "mods": hit,
            }));
        } else {
            out.push(json!({
                "name": f.name,
                "size": f.size,
                "mtimeMs": f.mtime_ms,
                "enabled": f.enabled,
            }));
        }
    }
    out
}

pub fn read_mod_jar_metadata_cached(
    mods_dir: &Path,
    files: &[InstanceFileItem],
    data_root: &Path,
) -> Vec<Value> {
    let cache_dir = data_root.join("cache");
    let _ = fs::create_dir_all(&cache_dir);
    let cache_path = cache_dir.join(MOD_META_CACHE_FILE);
    let mut cache: HashMap<String, Vec<Value>> = fs::read_to_string(&cache_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();

    let dir_prefix = mods_dir
        .to_string_lossy()
        .replace('/', "\\")
        .to_ascii_lowercase();
    let mut dirty = false;
    let mut out = Vec::with_capacity(files.len());

    for f in files {
        let key = mod_meta_cache_key(&dir_prefix, f);
        let mods = if let Some(hit) = cache.get(&key) {
            hit.clone()
        } else {
            let parsed = read_mod_jar_metadata(&mods_dir.join(&f.name));
            cache.insert(key, parsed.clone());
            dirty = true;
            parsed
        };
        out.push(json!({
            "name": f.name,
            "size": f.size,
            "mtimeMs": f.mtime_ms,
            "enabled": f.enabled,
            "mods": mods,
        }));
    }

    if dirty {
        if cache.len() > 2500 {
            // Keep cache bounded without losing current instance entries
            let keep: std::collections::HashSet<String> = files
                .iter()
                .map(|f| mod_meta_cache_key(&dir_prefix, f))
                .collect();
            cache.retain(|k, _| keep.contains(k));
        }
        if let Ok(text) = serde_json::to_string(&cache) {
            let tmp = cache_dir.join(format!("{MOD_META_CACHE_FILE}.tmp"));
            if fs::write(&tmp, text).is_ok() {
                let _ = fs::rename(&tmp, &cache_path);
            }
        }
    }

    out
}

pub fn read_mod_jar_metadata(jar_path: &Path) -> Vec<Value> {
    let Ok(file) = File::open(jar_path) else {
        return Vec::new();
    };
    let Ok(mut archive) = zip::ZipArchive::new(file) else {
        return Vec::new();
    };

    // 1. Fabric: fabric.mod.json
    if let Ok(mut e) = archive.by_name("fabric.mod.json") {
        let mut s = String::new();
        if e.read_to_string(&mut s).is_ok() {
            if let Ok(v) = serde_json::from_str::<Value>(&s) {
                let id = v.get("id").and_then(|x| x.as_str()).unwrap_or("");
                let name = v.get("name").and_then(|x| x.as_str()).unwrap_or(id);
                let version = v.get("version").and_then(|x| x.as_str()).unwrap_or("");
                let desc = v.get("description").and_then(|x| x.as_str()).unwrap_or("");
                let provides: Vec<String> = v
                    .get("provides")
                    .and_then(|x| x.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|p| p.as_str().map(String::from))
                            .collect()
                    })
                    .unwrap_or_default();
                if !id.is_empty() || !name.is_empty() {
                    return vec![make_mod_meta(id, name, version, desc, "fabric", Some(provides))];
                }
            }
        }
    }

    // 2. Quilt: quilt.mod.json
    if let Ok(mut e) = archive.by_name("quilt.mod.json") {
        let mut s = String::new();
        if e.read_to_string(&mut s).is_ok() {
            if let Ok(v) = serde_json::from_str::<Value>(&s) {
                if let Some(ql) = v.get("quilt_loader") {
                    let id = ql.get("id").and_then(|x| x.as_str()).unwrap_or("");
                    let ver = ql.get("version").and_then(|x| x.as_str()).unwrap_or("");
                    let md = ql.get("metadata");
                    let name = md
                        .and_then(|m| m.get("name"))
                        .and_then(|x| x.as_str())
                        .unwrap_or(id);
                    let desc = md
                        .and_then(|m| m.get("description"))
                        .and_then(|x| x.as_str())
                        .unwrap_or("");
                    let provides: Vec<String> = ql
                        .get("provides")
                        .and_then(|x| x.as_array())
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|p| {
                                    p.as_str()
                                        .or_else(|| p.get("id").and_then(|i| i.as_str()))
                                        .map(String::from)
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    return vec![make_mod_meta(id, name, ver, desc, "quilt", Some(provides))];
                }
            }
        }
    }

    fn read_manifest_impl_version(archive: &mut zip::ZipArchive<File>) -> String {
        if let Ok(mut mf) = archive.by_name("META-INF/MANIFEST.MF") {
            let mut s = String::new();
            if mf.read_to_string(&mut s).is_ok() {
                for line in s.lines() {
                    if let Some(rest) = line.strip_prefix("Implementation-Version:") {
                        let v = rest.trim();
                        if !v.is_empty() && !v.contains("${") {
                            return v.to_string();
                        }
                    }
                }
            }
        }
        String::new()
    }

    // 3. Forge / NeoForge: META-INF/neoforge.mods.toml or META-INF/mods.toml
    for toml_path in ["META-INF/neoforge.mods.toml", "META-INF/mods.toml"] {
        let content_str = if let Ok(mut e) = archive.by_name(toml_path) {
            let mut s = String::new();
            if e.read_to_string(&mut s).is_ok() {
                Some(s)
            } else {
                None
            }
        } else {
            None
        };
        if let Some(s) = content_str {
            let mut id = String::new();
            let mut name = String::new();
            let mut version = String::new();
            let mut in_mods = false;
            for line in s.lines() {
                let t = line.trim();
                if t.starts_with("[[mods]]") {
                    in_mods = true;
                    continue;
                }
                if t.starts_with('[') && !t.starts_with("[[mods]]") {
                    if in_mods && !id.is_empty() {
                        break;
                    }
                    in_mods = false;
                }
                if !in_mods {
                    continue;
                }
                if let Some((k, v)) = t.split_once('=') {
                    let key = k.trim();
                    let raw_v = v.trim();
                    let val = if let Some(rest) = raw_v.strip_prefix('"') {
                        rest.split('"').next().unwrap_or("").trim()
                    } else if let Some(rest) = raw_v.strip_prefix('\'') {
                        rest.split('\'').next().unwrap_or("").trim()
                    } else {
                        raw_v.split('#').next().unwrap_or("").trim()
                    };
                    match key {
                        "modId" if id.is_empty() => id = val.to_string(),
                        "displayName" if name.is_empty() => name = val.to_string(),
                        "version" if version.is_empty() => version = val.to_string(),
                        _ => {}
                    }
                }
            }
            if !id.is_empty() || !name.is_empty() {
                if name.is_empty() {
                    name = id.clone();
                }
                if version.is_empty() || version.contains("${") {
                    let resolved = read_manifest_impl_version(&mut archive);
                    if !resolved.is_empty() {
                        version = resolved;
                    } else if version.contains("${") {
                        version.clear();
                    }
                }
                let loader = if toml_path.contains("neoforge") {
                    "neoforge"
                } else {
                    "forge"
                };
                return vec![make_mod_meta(&id, &name, &version, "", loader, None)];
            }
        }
    }

    // 4. Legacy Forge: mcmod.info
    if let Ok(mut e) = archive.by_name("mcmod.info") {
        let mut s = String::new();
        if e.read_to_string(&mut s).is_ok() {
            if let Ok(v) = serde_json::from_str::<Value>(&s) {
                let arr = v
                    .as_array()
                    .or_else(|| v.get("modList").and_then(|x| x.as_array()));
                if let Some(list) = arr {
                    let out: Vec<Value> = list
                        .iter()
                        .filter_map(|m| {
                            let id = m.get("modid").and_then(|x| x.as_str())?;
                            let name = m.get("name").and_then(|x| x.as_str()).unwrap_or(id);
                            let version = m.get("version").and_then(|x| x.as_str()).unwrap_or("");
                            let desc = m.get("description").and_then(|x| x.as_str()).unwrap_or("");
                            Some(make_mod_meta(id, name, version, desc, "forge", None))
                        })
                        .collect();
                    if !out.is_empty() {
                        return out;
                    }
                }
            }
        }
    }

    Vec::new()
}

fn extract_json_icon_paths(val: Option<&Value>) -> Vec<String> {
    let Some(v) = val else { return Vec::new() };
    if let Some(s) = v.as_str() {
        return vec![s.to_string()];
    }
    if let Some(map) = v.as_object() {
        let mut sized: Vec<(i64, String)> = map
            .iter()
            .filter_map(|(k, path)| {
                let sz = k.parse::<i64>().ok()?;
                let p = path.as_str()?.to_string();
                Some(((sz - 64).abs(), p))
            })
            .collect();
        sized.sort_by_key(|(dist, _)| *dist);
        return sized.into_iter().map(|(_, p)| p).collect();
    }
    Vec::new()
}

fn extract_toml_logo_files(toml_text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in toml_text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            if k.trim() == "logoFile" {
                // Strip inline `# comment` outside quotes
                let mut raw = v.trim();
                let val = if let Some(rest) = raw.strip_prefix('"') {
                    rest.split('"').next().unwrap_or("")
                } else if let Some(rest) = raw.strip_prefix('\'') {
                    rest.split('\'').next().unwrap_or("")
                } else {
                    raw = raw.split('#').next().unwrap_or("").trim();
                    raw.trim_matches('"').trim_matches('\'')
                }
                .trim();
                if !val.is_empty() {
                    out.push(val.to_string());
                }
            }
        }
    }
    out
}

fn normalize_zip_rel_path(raw: &str) -> String {
    let replaced = raw.trim().replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for seg in replaced.split('/') {
        let seg = seg.trim();
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            parts.pop();
            continue;
        }
        parts.push(seg);
    }
    parts.join("/")
}

fn encode_image_bytes(bytes: &[u8]) -> Option<String> {
    let mime = detect_image_mime(bytes);
    if mime.is_empty() {
        return None;
    }
    Some(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

fn is_image_ext(lower_name: &str) -> bool {
    lower_name.ends_with(".png")
        || lower_name.ends_with(".jpg")
        || lower_name.ends_with(".jpeg")
        || lower_name.ends_with(".webp")
        || lower_name.ends_with(".gif")
}

pub fn read_archive_artwork(path: &Path, kind: &str) -> String {
    const MAX_ICON_BYTES: u64 = 4 * 1024 * 1024;

    // Support unpacked directory resourcepacks / shaderpacks directly
    if path.is_dir() {
        for cand in ["pack.png", "icon.png", "logo.png", "Pack.png"] {
            let p = path.join(cand);
            if let Ok(meta) = fs::metadata(&p) {
                if meta.is_file() && meta.len() > 0 && meta.len() <= MAX_ICON_BYTES {
                    if let Ok(bytes) = fs::read(&p) {
                        if let Some(url) = encode_image_bytes(&bytes) {
                            return url;
                        }
                    }
                }
            }
        }
        return String::new();
    }

    let Ok(file) = File::open(path) else {
        return String::new();
    };
    let Ok(mut archive) = zip::ZipArchive::new(file) else {
        return String::new();
    };

    // Build O(1) central-directory lowercase map without decompressing any entries
    let mut name_map: HashMap<String, String> = HashMap::new();
    let mut all_names: Vec<String> = Vec::new();
    for raw_name in archive.file_names() {
        let exact = raw_name.to_string();
        let norm = normalize_zip_rel_path(&exact).to_ascii_lowercase();
        if !norm.is_empty() {
            name_map.entry(norm).or_insert_with(|| exact.clone());
        }
        all_names.push(exact);
    }

    let read_text_entry = |archive: &mut zip::ZipArchive<File>, map: &HashMap<String, String>, key: &str| -> Option<String> {
        let exact = map.get(&key.to_ascii_lowercase())?;
        let e = archive.by_name(exact).ok()?;
        let mut s = String::new();
        e.take(512 * 1024).read_to_string(&mut s).ok()?;
        Some(s)
    };

    let mut icon_candidates: Vec<String> = Vec::new();
    if kind == "resourcepack" || kind == "shader" {
        icon_candidates.push("pack.png".into());
        icon_candidates.push("icon.png".into());
        icon_candidates.push("logo.png".into());
        // Depth-1 or Depth-2 wrapped folder pack.png (e.g. "MyPack/pack.png" or "other versions/Clean/pack.png")
        let mut nested_packs: Vec<(usize, String)> = Vec::new();
        for exact in &all_names {
            let norm = normalize_zip_rel_path(exact).to_ascii_lowercase();
            let depth = norm.matches('/').count();
            if norm.ends_with("/pack.png") && (depth == 1 || depth == 2) {
                nested_packs.push((depth, exact.clone()));
            }
        }
        nested_packs.sort_by_key(|(d, _)| *d);
        for (_, exact) in nested_packs {
            icon_candidates.push(exact);
        }
        // Any small root-level image as last resort
        for exact in &all_names {
            let norm = normalize_zip_rel_path(exact).to_ascii_lowercase();
            if !norm.contains('/') && is_image_ext(&norm) {
                icon_candidates.push(exact.clone());
            }
        }
    } else if kind == "mod" {
        if let Some(s) = read_text_entry(&mut archive, &name_map, "fabric.mod.json") {
            if let Ok(v) = serde_json::from_str::<Value>(s.trim_start_matches('\u{FEFF}')) {
                icon_candidates.extend(extract_json_icon_paths(v.get("icon")));
            }
        }
        if let Some(s) = read_text_entry(&mut archive, &name_map, "quilt.mod.json") {
            if let Ok(v) = serde_json::from_str::<Value>(s.trim_start_matches('\u{FEFF}')) {
                let qicon = v
                    .get("quilt_loader")
                    .and_then(|q| q.get("metadata"))
                    .and_then(|m| m.get("icon"));
                icon_candidates.extend(extract_json_icon_paths(qicon));
            }
        }
        for toml_path in ["meta-inf/neoforge.mods.toml", "meta-inf/mods.toml"] {
            if let Some(s) = read_text_entry(&mut archive, &name_map, toml_path) {
                icon_candidates.extend(extract_toml_logo_files(s.trim_start_matches('\u{FEFF}')));
            }
        }
        if let Some(s) = read_text_entry(&mut archive, &name_map, "mcmod.info") {
            if let Ok(v) = serde_json::from_str::<Value>(s.trim_start_matches('\u{FEFF}')) {
                let arr = v
                    .as_array()
                    .or_else(|| v.get("modList").and_then(|x| x.as_array()));
                if let Some(list) = arr {
                    for m in list {
                        icon_candidates.extend(extract_json_icon_paths(m.get("logoFile")));
                    }
                } else {
                    icon_candidates.extend(extract_json_icon_paths(v.get("logoFile")));
                }
            }
        }
        icon_candidates.push("logo.png".into());
        icon_candidates.push("icon.png".into());
        icon_candidates.push("mod_logo.png".into());
        icon_candidates.push("pack.png".into());
        // Root-level *_logo.png / *_icon.png first, then any root-level image (e.g. waystones.png, imblocker.png)
        for exact in &all_names {
            let norm = normalize_zip_rel_path(exact).to_ascii_lowercase();
            if !norm.contains('/') && is_image_ext(&norm) && (norm.contains("logo") || norm.contains("icon")) {
                icon_candidates.push(exact.clone());
            }
        }
        for exact in &all_names {
            let norm = normalize_zip_rel_path(exact).to_ascii_lowercase();
            if !norm.contains('/') && is_image_ext(&norm) {
                icon_candidates.push(exact.clone());
            }
        }
        // Mod asset root icon/logo (e.g. assets/<modid>/icon.png, assets/<modid>/idas_logo.png)
        for exact in &all_names {
            let norm = normalize_zip_rel_path(exact).to_ascii_lowercase();
            if norm.starts_with("assets/") && norm.matches('/').count() == 2 && is_image_ext(&norm) {
                let file_part = norm.rsplit('/').next().unwrap_or("");
                if file_part == "icon.png"
                    || file_part == "logo.png"
                    || file_part.contains("logo")
                    || file_part.contains("icon")
                {
                    icon_candidates.push(exact.clone());
                }
            }
        }
    }

    let mut tried = std::collections::HashSet::new();
    for raw_cand in icon_candidates {
        let norm = normalize_zip_rel_path(&raw_cand).to_ascii_lowercase();
        if norm.is_empty() || !tried.insert(norm.clone()) {
            continue;
        }
        let Some(exact) = name_map.get(&norm) else {
            continue;
        };
        if let Ok(mut e) = archive.by_name(exact) {
            // Never silently truncate a PNG mid-stream (produces corrupt base64 that fails decode)
            if e.size() == 0 || e.size() > MAX_ICON_BYTES {
                continue;
            }
            let mut buf = Vec::with_capacity(e.size().min(256 * 1024) as usize);
            if e.read_to_end(&mut buf).is_ok() {
                if let Some(url) = encode_image_bytes(&buf) {
                    return url;
                }
            }
        }
    }
    String::new()
}

/// Exact CurseForge Murmur2 file fingerprint (seed 1, strips ASCII whitespace 9/10/13/32).
pub fn curseforge_murmur2(data: &[u8]) -> u32 {
    const M: u32 = 0x5bd1_e995;
    const R: u32 = 24;
    let norm_len = data
        .iter()
        .filter(|&&b| !matches!(b, 9 | 10 | 13 | 32))
        .count() as u32;
    let mut h: u32 = 1 ^ norm_len;
    let mut cur: u32 = 0;
    let mut shift: u32 = 0;
    for &b in data {
        if matches!(b, 9 | 10 | 13 | 32) {
            continue;
        }
        cur |= (b as u32) << shift;
        shift += 8;
        if shift == 32 {
            let mut k = cur.wrapping_mul(M);
            k ^= k >> R;
            k = k.wrapping_mul(M);
            h = h.wrapping_mul(M);
            h ^= k;
            cur = 0;
            shift = 0;
        }
    }
    if shift > 0 {
        h ^= cur;
        h = h.wrapping_mul(M);
    }
    h ^= h >> 13;
    h = h.wrapping_mul(M);
    h ^= h >> 15;
    h
}

fn remote_artwork_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent("PIZZA-Launcher/0.6 (+https://github.com/yyy1441drq1/MyMCLauncher)")
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(6))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

fn remote_artwork_semaphore() -> &'static tokio::sync::Semaphore {
    static SEM: OnceLock<tokio::sync::Semaphore> = OnceLock::new();
    SEM.get_or_init(|| tokio::sync::Semaphore::new(6))
}

fn extract_shader_search_query(filename: &str) -> Option<String> {
    let lower = filename.to_ascii_lowercase();
    let known: &[(&str, &str)] = &[
        ("complementaryreimagined", "Complementary Shaders - Reimagined"),
        ("complementaryunbound", "Complementary Shaders - Unbound"),
        ("photon", "Photon Shader"),
        ("bliss", "Bliss Shaders"),
        ("bsl", "BSL Shaders"),
        ("solas", "Solas Shader"),
        ("makeup", "MakeUp - Ultra Fast"),
        ("sildur", "Sildur's Vibrant Shaders"),
        ("rethinking", "Rethinking Voxels"),
        ("miniature", "Miniature Shader"),
        ("kappa", "Kappa Shader"),
        ("nostalgia", "Nostalgia Shader"),
        ("insanity", "Insanity Shader"),
        ("astralex", "AstraLex"),
        ("chocapic", "Chocapic13"),
        ("seus", "SEUS"),
    ];
    for (needle, query) in known {
        if lower.contains(needle) {
            return Some((*query).to_string());
        }
    }
    None
}

/// Optional online icon fallback for Mods, Resource Packs & Shaders that ship no
/// embedded icon inside their archive:
///   1. Modrinth exact SHA-1 file hash lookup
///   2. CurseForge exact Murmur2 file fingerprint lookup (via MCIM mirror)
///   3. Known shaderpack title lookup on Modrinth (for repacked/modified shader ZIPs)
/// Caches resolved image bytes (and negative misses) under `data_root/cache/file-icons/` by SHA-1.
pub async fn resolve_remote_file_artwork(
    path: &Path,
    kind: &str,
    data_root: &Path,
    prefer_mirror: bool,
) -> String {
    use sha1::{Digest, Sha1};

    if !path.is_file() {
        return String::new();
    }
    let path_owned = path.to_path_buf();
    let Ok(Ok((sha1_hex, cf_fp))) = tokio::task::spawn_blocking(move || -> Result<(String, u32), String> {
        let bytes = fs::read(&path_owned).map_err(|e| e.to_string())?;
        let mut hasher = Sha1::new();
        hasher.update(&bytes);
        let sha1 = hex::encode(hasher.finalize());
        let fp = curseforge_murmur2(&bytes);
        Ok((sha1, fp))
    })
    .await
    else {
        return String::new();
    };

    let cache_dir = data_root.join("cache").join("file-icons");
    let _ = fs::create_dir_all(&cache_dir);
    let cache_file = cache_dir.join(&sha1_hex);
    let miss_file = cache_dir.join(format!("{sha1_hex}.miss2"));

    if let Ok(bytes) = fs::read(&cache_file) {
        if let Some(url) = encode_image_bytes(&bytes) {
            return url;
        }
    }
    if let Ok(meta) = fs::metadata(&miss_file) {
        if let Ok(modified) = meta.modified() {
            if std::time::SystemTime::now()
                .duration_since(modified)
                .map(|d| d.as_secs() < 86_400)
                .unwrap_or(false)
            {
                return String::new();
            }
        }
    }

    let Ok(_permit) = remote_artwork_semaphore().acquire().await else {
        return String::new();
    };
    let client = remote_artwork_client();

    let mr_bases: &[&str] = if prefer_mirror {
        &["https://mod.mcimirror.top/modrinth/v2", "https://api.modrinth.com/v2"]
    } else {
        &["https://api.modrinth.com/v2", "https://mod.mcimirror.top/modrinth/v2"]
    };

    let mut icon_url = String::new();
    let mut definitive_miss = true;

    // Tier 1: Modrinth exact SHA-1 lookup
    let mut mr_project_id = String::new();
    for base in mr_bases {
        let url = format!("{base}/version_file/{sha1_hex}?algorithm=sha1");
        match client.get(&url).send().await {
            Ok(resp) if resp.status().is_success() => {
                if let Ok(v) = resp.json::<Value>().await {
                    if let Some(pid) = v.get("project_id").and_then(|x| x.as_str()) {
                        mr_project_id = pid.to_string();
                        break;
                    }
                }
            }
            Ok(resp) if resp.status().as_u16() == 404 => {
                break;
            }
            _ => {
                definitive_miss = false;
                continue;
            }
        }
    }
    if !mr_project_id.is_empty() {
        for base in mr_bases {
            let url = format!("{base}/project/{mr_project_id}");
            if let Ok(resp) = client.get(&url).send().await {
                if resp.status().is_success() {
                    if let Ok(v) = resp.json::<Value>().await {
                        if let Some(u) = v.get("icon_url").and_then(|x| x.as_str()).filter(|s| !s.is_empty()) {
                            icon_url = u.to_string();
                            break;
                        }
                    }
                }
            }
        }
    }

    // Tier 2: CurseForge exact Murmur2 fingerprint lookup via MCIM mirror
    if icon_url.is_empty() && cf_fp != 0 {
        let fp_url = "https://mod.mcimirror.top/curseforge/v1/fingerprints";
        match client
            .post(fp_url)
            .json(&json!({ "fingerprints": [cf_fp] }))
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => {
                if let Ok(v) = resp.json::<Value>().await {
                    let mod_id = v
                        .get("data")
                        .and_then(|d| d.get("exactMatches"))
                        .and_then(|arr| arr.as_array())
                        .and_then(|a| a.first())
                        .and_then(|m| m.get("id").and_then(|x| x.as_u64()));
                    if let Some(mid) = mod_id {
                        let mod_url = format!("https://mod.mcimirror.top/curseforge/v1/mods/{mid}");
                        if let Ok(mresp) = client.get(&mod_url).send().await {
                            if mresp.status().is_success() {
                                if let Ok(mv) = mresp.json::<Value>().await {
                                    let logo = mv
                                        .get("data")
                                        .and_then(|d| d.get("logo"))
                                        .and_then(|l| l.get("thumbnailUrl").or_else(|| l.get("url")))
                                        .and_then(|s| s.as_str())
                                        .unwrap_or("");
                                    if !logo.is_empty() {
                                        icon_url = logo.to_string();
                                    }
                                }
                            }
                        }
                    }
                }
            }
            _ => {
                definitive_miss = false;
            }
        }
    }

    // Tier 3: Repacked/modified shaderpack name lookup on Modrinth
    if icon_url.is_empty() && kind == "shader" {
        if let Some(fname) = path.file_name().and_then(|n| n.to_str()) {
            if let Some(query) = extract_shader_search_query(fname) {
                for base in mr_bases {
                    let url = format!("{base}/search");
                    if let Ok(resp) = client
                        .get(&url)
                        .query(&[
                            ("query", query.as_str()),
                            ("facets", r#"[["project_type:shader"]]"#),
                            ("limit", "1"),
                        ])
                        .send()
                        .await
                    {
                        if resp.status().is_success() {
                            if let Ok(v) = resp.json::<Value>().await {
                                if let Some(u) = v
                                    .get("hits")
                                    .and_then(|h| h.as_array())
                                    .and_then(|a| a.first())
                                    .and_then(|hit| hit.get("icon_url"))
                                    .and_then(|s| s.as_str())
                                    .filter(|s| !s.is_empty())
                                {
                                    icon_url = u.to_string();
                                    break;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if icon_url.is_empty() {
        if definitive_miss {
            let _ = fs::write(&miss_file, b"");
        }
        return String::new();
    }

    if let Ok(data_url) = project_icon_data_url(data_root, &icon_url, &[]).await {
        if !data_url.is_empty() {
            if let Some((_, b64)) = data_url.split_once(";base64,") {
                if let Ok(raw) = base64::engine::general_purpose::STANDARD.decode(b64) {
                    let _ = fs::write(&cache_file, &raw);
                }
            }
            return data_url;
        }
    }
    String::new()
}

pub fn read_instance_artwork(game_dir: &Path) -> String {
    for name in [
        "icon.png",
        "PCL/Logo.png",
        "PCL/Logo.jpg",
        "PCL/Logo.webp",
        "pack.png",
        "cover.png",
        "cover.jpg",
        "cover.webp",
        "instance.png",
    ] {
        let p = game_dir.join(name);
        if let Ok(bytes) = fs::read(&p) {
            if bytes.len() <= 5 * 1024 * 1024 {
                let mime = detect_image_mime(&bytes);
                if !mime.is_empty() {
                    return format!(
                        "data:{mime};base64,{}",
                        base64::engine::general_purpose::STANDARD.encode(&bytes)
                    );
                }
            }
        }
    }
    String::new()
}

pub fn export_instance_zip(game_dir: &Path, output_zip: &Path, include_saves: bool) -> Result<(), String> {
    let mut folders = vec![
        "mods",
        "resourcepacks",
        "shaderpacks",
        "config",
        "defaultconfigs",
        "kubejs",
        "scripts",
    ];
    if include_saves {
        folders.push("saves");
    }

    let tmp = output_zip.with_extension("zip.tmp");
    let file = File::create(&tmp).map_err(|e| format!("无法创建导出文件: {e}"))?;
    let mut writer = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);

    for folder in folders {
        let dir = game_dir.join(folder);
        if dir.is_dir() {
            add_dir_to_zip(&mut writer, &dir, folder, options)?;
        }
    }
    writer.finish().map_err(|e| format!("完成压缩失败: {e}"))?;
    atomic_rename(&tmp, output_zip)
}

pub fn add_dir_to_zip(
    writer: &mut zip::ZipWriter<File>,
    dir: &Path,
    prefix: &str,
    options: zip::write::SimpleFileOptions,
) -> Result<(), String> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Ok(());
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let zip_name = if prefix.is_empty() {
            name
        } else {
            format!("{prefix}/{name}")
        };
        if path.is_dir() {
            add_dir_to_zip(writer, &path, &zip_name, options)?;
        } else if path.is_file() {
            writer
                .start_file(&zip_name, options)
                .map_err(|e| e.to_string())?;
            let mut f = File::open(&path).map_err(|e| e.to_string())?;
            std::io::copy(&mut f, writer).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

pub fn enable_instance_file(
    game_dir: &Path,
    kind: &str,
    name: &str,
    enabled: bool,
) -> Result<(), String> {
    if !matches_file_ext(kind, name) || name.contains('/') || name.contains('\\') {
        return Err("文件类型或名称无效".into());
    }
    let dir = game_dir.join(subfolder_for_type(kind)?);
    let current = dir.join(name);
    if !current.is_file() {
        return Err("文件已不存在".into());
    }
    let is_disabled = name.to_lowercase().ends_with(".disabled");
    if is_disabled != enabled {
        return Ok(());
    }
    let next_name = if enabled {
        name[..name.len() - 9].to_string()
    } else {
        format!("{name}.disabled")
    };
    let target = dir.join(next_name);
    if target.exists() {
        return Err("同名目标文件已存在".into());
    }
    fs::rename(&current, &target).map_err(|e| format!("重命名文件失败: {e}"))
}

pub fn delete_instance_file(game_dir: &Path, kind: &str, name: &str) -> Result<(), String> {
    if !matches_file_ext(kind, name) || name.contains('/') || name.contains('\\') {
        return Err("文件类型或名称无效".into());
    }
    let dir = game_dir.join(subfolder_for_type(kind)?);
    let current = dir.join(name);
    if !current.is_file() {
        return Err("文件已不存在".into());
    }
    crate::toolbox::trash_path(&current)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DepCheckInput {
    pub key: String,
    #[serde(default)]
    pub slug: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub raw_title: String,
    #[serde(default)]
    pub r#type: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledDepStatus {
    pub installed: bool,
    pub enabled: bool,
    pub version: String,
    pub file: String,
}

fn norm_mod_key(input: &str) -> String {
    input
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

fn strip_mod_suffixes(norm: &str) -> String {
    let mut s = norm.to_string();
    for suf in [
        "neoforge",
        "fabric",
        "forge",
        "quilt",
        "library",
        "api",
        "lib",
        "mod",
    ] {
        if let Some(rest) = s.strip_suffix(suf) {
            if rest.len() >= 3 {
                s = rest.to_string();
            }
        }
    }
    s
}

fn strip_filename_ext(name: &str) -> String {
    let mut base = name;
    for ext in [".disabled", ".jar", ".zip"] {
        if let Some(rest) = base.strip_suffix(ext) {
            base = rest;
        }
    }
    base.to_string()
}

fn split_filename_stem_and_version(name: &str) -> (String, String) {
    let base = strip_filename_ext(name);
    let bytes = base.as_bytes();
    for i in 1..bytes.len() {
        let sep = matches!(bytes[i - 1], b'-' | b'_' | b'+' | b' ');
        let next_is_ver = bytes[i].is_ascii_digit()
            || (bytes[i] == b'v' && i + 1 < bytes.len() && bytes[i + 1].is_ascii_digit());
        if sep && next_is_ver {
            let stem = base[..i - 1].trim();
            let ver = base[i..].trim().trim_start_matches(['v', 'V']);
            return (stem.to_string(), ver.to_string());
        }
    }
    (base, String::new())
}

struct ScannedFileRecord {
    file: String,
    enabled: bool,
    version: String,
    keys: Vec<String>,
    stripped_keys: Vec<String>,
}

fn scan_installed_records(game_dir: &Path, kind: &str) -> Vec<ScannedFileRecord> {
    let Ok(sub) = subfolder_for_type(kind) else {
        return Vec::new();
    };
    let dir = game_dir.join(sub);
    let Ok(files) = list_instance_files(game_dir, kind) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in files {
        let path = dir.join(&item.name);
        let (stem, fname_ver) = split_filename_stem_and_version(&item.name);
        let mut keys = Vec::new();
        let mut version = String::new();

        if kind == "mod" {
            let metas = read_mod_jar_metadata(&path);
            for m in &metas {
                if let Some(id) = m.get("id").and_then(|v| v.as_str()) {
                    let k = norm_mod_key(id);
                    if !k.is_empty() {
                        keys.push(k);
                    }
                }
                if let Some(name) = m.get("name").and_then(|v| v.as_str()) {
                    let k = norm_mod_key(name);
                    if !k.is_empty() {
                        keys.push(k);
                    }
                }
                if let Some(arr) = m.get("provides").and_then(|v| v.as_array()) {
                    for p in arr {
                        if let Some(ps) = p.as_str() {
                            let k = norm_mod_key(ps);
                            if !k.is_empty() {
                                keys.push(k);
                            }
                        }
                    }
                }
                if version.is_empty() {
                    if let Some(ver) = m.get("version").and_then(|v| v.as_str()) {
                        let clean = ver.trim();
                        if !clean.is_empty() && !clean.contains("${") {
                            version = clean.to_string();
                        }
                    }
                }
            }
        }

        let stem_key = norm_mod_key(&stem);
        if !stem_key.is_empty() {
            keys.push(stem_key);
        }
        if version.is_empty() {
            version = fname_ver;
        }
        keys.sort();
        keys.dedup();
        let mut stripped_keys: Vec<String> = keys
            .iter()
            .map(|k| strip_mod_suffixes(k))
            .filter(|k| k.len() >= 3)
            .collect();
        stripped_keys.sort();
        stripped_keys.dedup();

        out.push(ScannedFileRecord {
            file: item.name,
            enabled: item.enabled,
            version,
            keys,
            stripped_keys,
        });
    }
    out
}

pub fn check_installed_deps(
    game_dir: &Path,
    deps: &[DepCheckInput],
) -> HashMap<String, InstalledDepStatus> {
    let mut cache: HashMap<String, Vec<ScannedFileRecord>> = HashMap::new();
    let mut result: HashMap<String, InstalledDepStatus> = HashMap::new();

    for dep in deps {
        let kind = match dep.r#type.as_str() {
            "resourcepack" | "shader" => dep.r#type.as_str(),
            _ => "mod",
        };
        let records = cache
            .entry(kind.to_string())
            .or_insert_with(|| scan_installed_records(game_dir, kind));

        let mut want_keys: Vec<String> = Vec::new();
        for raw in [&dep.slug, &dep.raw_title, &dep.title] {
            let k = norm_mod_key(raw);
            if k.len() >= 2 {
                want_keys.push(k);
            }
        }
        want_keys.sort();
        want_keys.dedup();
        let want_stripped: Vec<String> = want_keys
            .iter()
            .map(|k| strip_mod_suffixes(k))
            .filter(|k| k.len() >= 3)
            .collect();

        let mut best: Option<(u8, &ScannedFileRecord)> = None;
        for rec in records.iter() {
            let mut score: u8 = 0;
            if want_keys.iter().any(|w| rec.keys.iter().any(|r| r == w)) {
                score = 3;
            } else if want_stripped
                .iter()
                .any(|w| rec.stripped_keys.iter().any(|r| r == w))
            {
                score = 2;
            } else if want_stripped.iter().any(|w| {
                w.len() >= 6
                    && rec
                        .stripped_keys
                        .iter()
                        .any(|r| r.len() >= 6 && (r.starts_with(w) || w.starts_with(r)))
            }) {
                score = 1;
            }
            if score == 0 {
                continue;
            }
            let replace = match best {
                None => true,
                Some((prev_score, prev_rec)) => {
                    score > prev_score || (score == prev_score && rec.enabled && !prev_rec.enabled)
                }
            };
            if replace {
                best = Some((score, rec));
            }
        }

        if let Some((_, rec)) = best {
            result.insert(
                dep.key.clone(),
                InstalledDepStatus {
                    installed: true,
                    enabled: rec.enabled,
                    version: rec.version.clone(),
                    file: rec.file.clone(),
                },
            );
        }
    }

    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn checks_installed_dependencies_and_extracts_versions() {
        let tmp = std::env::temp_dir().join(format!("pizza-deps-{}", uuid::Uuid::new_v4()));
        let mods = tmp.join("mods");
        fs::create_dir_all(&mods).unwrap();

        // 1. Fabric mod with provides + version
        {
            let f = File::create(mods.join("fabric-api-0.115.0+1.21.1.jar")).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            z.start_file("fabric.mod.json", opts).unwrap();
            z.write_all(br#"{"id":"fabric-api","name":"Fabric API","version":"0.115.0+1.21.1","provides":["fabric"]}"#)
                .unwrap();
            z.finish().unwrap();
        }

        // 2. NeoForge mod with ${file.jarVersion} resolved from MANIFEST.MF
        {
            let f = File::create(mods.join("sodium-neoforge-0.6.13.jar")).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            z.start_file("META-INF/neoforge.mods.toml", opts).unwrap();
            z.write_all(b"[[mods]]\nmodId=\"sodium\"\ndisplayName=\"Sodium\"\nversion=\"${file.jarVersion}\"\n")
                .unwrap();
            z.start_file("META-INF/MANIFEST.MF", opts).unwrap();
            z.write_all(b"Manifest-Version: 1.0\nImplementation-Version: 0.6.13+mc1.21.1\n")
                .unwrap();
            z.finish().unwrap();
        }

        // 3. Disabled mod matched via suffix stripping (architectury-api -> architectury)
        {
            let f = File::create(mods.join("architectury-13.0.8-fabric.jar.disabled")).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            z.start_file("fabric.mod.json", opts).unwrap();
            z.write_all(br#"{"id":"architectury","name":"Architectury","version":"13.0.8"}"#)
                .unwrap();
            z.finish().unwrap();
        }

        let deps = vec![
            DepCheckInput {
                key: "modrinth:P7dR8mSH".into(),
                slug: "fabric-api".into(),
                title: "Fabric API".into(),
                raw_title: "Fabric API".into(),
                r#type: "mod".into(),
            },
            DepCheckInput {
                key: "modrinth:AANobbMI".into(),
                slug: "sodium".into(),
                title: "钠 / Sodium".into(),
                raw_title: "Sodium".into(),
                r#type: "mod".into(),
            },
            DepCheckInput {
                key: "modrinth:lhGA9TYQ".into(),
                slug: "architectury-api".into(),
                title: "Architectury API".into(),
                raw_title: "Architectury API".into(),
                r#type: "mod".into(),
            },
            DepCheckInput {
                key: "modrinth:missing".into(),
                slug: "cloth-config".into(),
                title: "Cloth Config".into(),
                raw_title: "Cloth Config API".into(),
                r#type: "mod".into(),
            },
        ];

        let found = check_installed_deps(&tmp, &deps);
        assert_eq!(found["modrinth:P7dR8mSH"].version, "0.115.0+1.21.1");
        assert!(found["modrinth:P7dR8mSH"].enabled);
        assert_eq!(found["modrinth:AANobbMI"].version, "0.6.13+mc1.21.1");
        assert!(found["modrinth:AANobbMI"].enabled);
        assert_eq!(found["modrinth:lhGA9TYQ"].version, "13.0.8");
        assert!(!found["modrinth:lhGA9TYQ"].enabled);
        assert!(!found.contains_key("modrinth:missing"));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn loads_embedded_chinese_mod_dictionary_and_expands_query() {
        let db = get_dict("mod").unwrap();
        assert!(db.entries.len() > 1000, "mod dictionary should contain >1000 entries");
        let expanded = expand_chinese_query("mod", "钠", "modrinth");
        assert!(
            expanded.to_lowercase().contains("sodium"),
            "expected sodium, got {expanded}"
        );

        let mut item = json!({
            "id": "AANobbMI",
            "slug": "sodium",
            "title": "Sodium",
            "description": "Modern rendering engine"
        });
        enrich_localized_item(&mut item, "mod", "modrinth");
        assert_eq!(item["title"], "钠");
        assert_eq!(item["rawTitle"], "Sodium");
        assert!(item["wikiUrl"]
            .as_str()
            .unwrap_or("")
            .starts_with("https://www.mcmod.cn/class/"));
    }

    #[test]
    fn reads_pcl_instance_logo_and_neoforge_jar_logo() {
        let tmp = std::env::temp_dir().join(format!("pizza-art-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(tmp.join("PCL")).unwrap();
        // Minimal valid 8-byte PNG header
        let fake_png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR";
        fs::write(tmp.join("PCL").join("Logo.png"), fake_png).unwrap();
        let inst_art = read_instance_artwork(&tmp);
        assert!(
            inst_art.starts_with("data:image/png;base64,"),
            "expected PCL/Logo.png data URL, got {inst_art}"
        );

        let jar = tmp.join("create.jar");
        {
            let f = File::create(&jar).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            z.start_file("META-INF/neoforge.mods.toml", opts).unwrap();
            z.write_all(b"[[mods]]\nmodId=\"create\"\nlogoFile=\"assets/create/icon.png\"\n")
                .unwrap();
            z.start_file("assets/create/icon.png", opts).unwrap();
            z.write_all(fake_png).unwrap();
            z.finish().unwrap();
        }
        let mod_art = read_archive_artwork(&jar, "mod");
        assert!(
            mod_art.starts_with("data:image/png;base64,"),
            "expected NeoForge logoFile data URL, got {mod_art}"
        );
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn reads_fabric_mod_metadata_from_jar() {
        let tmp = std::env::temp_dir().join(format!("pizza-modmeta-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let jar = tmp.join("sodium.jar");
        {
            let f = File::create(&jar).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            z.start_file("fabric.mod.json", opts).unwrap();
            z.write_all(br#"{"id":"sodium","name":"Sodium","version":"0.6.0","description":"Fast renderer"}"#)
                .unwrap();
            z.finish().unwrap();
        }
        let meta = read_mod_jar_metadata(&jar);
        assert_eq!(meta.len(), 1);
        assert_eq!(meta[0]["id"], "sodium");
        assert_eq!(meta[0]["name"], "Sodium");
        assert_eq!(meta[0]["title"], "Sodium");
        assert_eq!(meta[0]["cnTitle"], "钠");
        assert_eq!(meta[0]["loader"], "fabric");

        // Verify cached metadata is attached immediately on Frame-1 files listing
        let data_root = tmp.join("data");
        let files = list_instance_files(&tmp, "mod").unwrap_or_default();
        assert!(files.is_empty()); // tmp itself has no mods/ subdir
        let mods_dir = tmp.join("mods");
        fs::create_dir_all(&mods_dir).unwrap();
        fs::copy(&jar, mods_dir.join("sodium.jar")).unwrap();
        let list = list_instance_files(&tmp, "mod").unwrap();
        let before = attach_cached_mod_metadata(&mods_dir, &list, &data_root);
        assert!(before[0].get("mods").is_none());
        let populated = read_mod_jar_metadata_cached(&mods_dir, &list, &data_root);
        assert_eq!(populated[0]["mods"][0]["cnTitle"], "钠");
        let after = attach_cached_mod_metadata(&mods_dir, &list, &data_root);
        assert_eq!(after[0]["mods"][0]["cnTitle"], "钠");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn reads_relative_toml_logo_case_insensitive_pack_png_and_folder_art() {
        let tmp = std::env::temp_dir().join(format!("pizza-art-edge-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let fake_png: &[u8] = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR";

        // 1. NeoForge JAR with ../assets/... logoFile and inline # comment
        let jar1 = tmp.join("idas.jar");
        {
            let f = File::create(&jar1).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            z.start_file("META-INF/neoforge.mods.toml", opts).unwrap();
            z.write_all(b"[[mods]]\nmodId=\"idas\"\nlogoFile=\"../assets/idas/idas_logo.png\" # optional\n")
                .unwrap();
            z.start_file("assets/idas/idas_logo.png", opts).unwrap();
            z.write_all(fake_png).unwrap();
            z.finish().unwrap();
        }
        assert!(read_archive_artwork(&jar1, "mod").starts_with("data:image/png;base64,"));

        // 2. Datapack-style mod JAR with undeclared root pack.png
        let jar2 = tmp.join("tidal.jar");
        {
            let f = File::create(&jar2).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            z.start_file("pack.png", opts).unwrap();
            z.write_all(fake_png).unwrap();
            z.finish().unwrap();
        }
        assert!(read_archive_artwork(&jar2, "mod").starts_with("data:image/png;base64,"));

        // 3. Resourcepack ZIP with uppercase Pack.PNG
        let rp = tmp.join("rp.zip");
        {
            let f = File::create(&rp).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            z.start_file("Pack.PNG", opts).unwrap();
            z.write_all(fake_png).unwrap();
            z.finish().unwrap();
        }
        assert!(read_archive_artwork(&rp, "resourcepack").starts_with("data:image/png;base64,"));

        // 4. Unpacked folder resourcepack with pack.png
        let folder_rp = tmp.join("UnpackedPack");
        fs::create_dir_all(&folder_rp).unwrap();
        fs::write(folder_rp.join("pack.png"), fake_png).unwrap();
        assert!(read_archive_artwork(&folder_rp, "resourcepack").starts_with("data:image/png;base64,"));

        // 5. Root-level <modid>.png (e.g. waystones.png) and depth-2 resourcepack pack.png
        let jar3 = tmp.join("waystones.jar");
        {
            let f = File::create(&jar3).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            z.start_file("waystones.png", opts).unwrap();
            z.write_all(fake_png).unwrap();
            z.finish().unwrap();
        }
        assert!(read_archive_artwork(&jar3, "mod").starts_with("data:image/png;base64,"));

        let rp2 = tmp.join("hud.zip");
        {
            let f = File::create(&rp2).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            z.start_file("other versions/Clean version/pack.png", opts).unwrap();
            z.write_all(fake_png).unwrap();
            z.finish().unwrap();
        }
        assert!(read_archive_artwork(&rp2, "resourcepack").starts_with("data:image/png;base64,"));

        // 6. CurseForge Murmur2 ignores ASCII whitespace bytes (9, 10, 13, 32)
        assert_eq!(curseforge_murmur2(b"hello world"), curseforge_murmur2(b"he\tllo\r\nwo rld"));
        assert_ne!(curseforge_murmur2(b"hello"), 0);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn enables_and_disables_mod_files() {
        let tmp = std::env::temp_dir().join(format!("pizza-files-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(tmp.join("mods")).unwrap();
        fs::write(tmp.join("mods").join("demo.jar"), b"jar").unwrap();

        enable_instance_file(&tmp, "mod", "demo.jar", false).unwrap();
        assert!(tmp.join("mods").join("demo.jar.disabled").is_file());

        let list = list_instance_files(&tmp, "mod").unwrap();
        assert_eq!(list.len(), 1);
        assert!(!list[0].enabled);

        enable_instance_file(&tmp, "mod", "demo.jar.disabled", true).unwrap();
        assert!(tmp.join("mods").join("demo.jar").is_file());
        let _ = fs::remove_dir_all(&tmp);
    }
}
