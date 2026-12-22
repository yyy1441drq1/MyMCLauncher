use crate::download::{atomic_rename, make_http_client};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

const MOJANG_BASE: &str = "https://launchercontent.mojang.com";
const UPDATE_PAGE: &str = "https://www.minecraft.net/en-us/updates";
const MOJANG_NEWS_URL: &str = "https://launchercontent.mojang.com/v2/news.json";
const JAVA_PATCHES_URL: &str = "https://launchercontent.mojang.com/v2/javaPatchNotes.json";
const MODRINTH_RSS_URL: &str = "https://modrinth.com/news/feed/rss.xml";
const FRESH_MS: u64 = 30 * 60 * 1000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewsItem {
    pub id: String,
    pub source: String,
    pub title: String,
    pub time: i64,
    pub link: String,
    pub summary: String,
    pub image: String,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub item_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub patch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct SourceBucket {
    items: Vec<NewsItem>,
    time: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct NewsCacheFile {
    version: u32,
    sources: HashMap<String, SourceBucket>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn is_valid_news_article_url(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s == UPDATE_PAGE {
        return Some(s.to_string());
    }
    if (s.starts_with("https://www.minecraft.net/") || s.starts_with("https://minecraft.net/"))
        && s.contains("/article/")
    {
        return Some(s.split('?').next().unwrap_or(s).to_string());
    }
    if s.starts_with("https://modrinth.com/news/article/") {
        return Some(s.to_string());
    }
    None
}

fn valid_news_image(raw: Option<&str>) -> String {
    let Some(s) = raw else { return String::new() };
    let t = s.trim();
    if t.starts_with("/v2/images/") {
        format!("{MOJANG_BASE}{t}")
    } else if t.starts_with(&format!("{MOJANG_BASE}/v2/images/")) {
        t.to_string()
    } else {
        String::new()
    }
}

pub fn strip_html(raw: &str, max_chars: usize) -> String {
    let trimmed = raw
        .trim()
        .strip_prefix("<![CDATA[")
        .and_then(|s| s.strip_suffix("]]>"))
        .unwrap_or(raw.trim());
    let mut out = String::with_capacity(trimmed.len().min(max_chars));
    let mut in_tag = false;
    let mut prev_space = false;
    for ch in trimmed.chars() {
        if ch == '<' {
            in_tag = true;
            continue;
        }
        if ch == '>' {
            in_tag = false;
            if !prev_space && !out.is_empty() {
                out.push(' ');
                prev_space = true;
            }
            continue;
        }
        if in_tag {
            continue;
        }
        if ch.is_whitespace() {
            if !prev_space && !out.is_empty() {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    out.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .trim()
        .chars()
        .take(max_chars)
        .collect()
}

fn parse_date_ms(s: &str) -> Option<i64> {
    let t = s.trim();
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(t) {
        return Some(dt.timestamp_millis());
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc2822(t) {
        return Some(dt.timestamp_millis());
    }
    if let Ok(d) = chrono::NaiveDate::parse_from_str(t, "%Y-%m-%d") {
        return d.and_hms_opt(0, 0, 0).map(|dt| dt.and_utc().timestamp_millis());
    }
    None
}

fn parse_mojang_news(raw: &str) -> Vec<NewsItem> {
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let Some(entries) = val.get("entries").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in entries {
        let is_java = item
            .get("newsType")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .any(|x| x.as_str().map(|s| s.eq_ignore_ascii_case("java")).unwrap_or(false))
            })
            .unwrap_or(false);
        if !is_java {
            continue;
        }
        let Some(link) = item
            .get("readMoreLink")
            .and_then(|v| v.as_str())
            .and_then(is_valid_news_article_url)
        else {
            continue;
        };
        let Some(time) = item
            .get("date")
            .and_then(|v| v.as_str())
            .and_then(parse_date_ms)
        else {
            continue;
        };
        let title = strip_html(item.get("title").and_then(|v| v.as_str()).unwrap_or(""), 200);
        if title.is_empty() || !seen.insert(link.clone()) {
            continue;
        }
        let img = item
            .get("newsPageImage")
            .or_else(|| item.get("playPageImage"))
            .and_then(|i| i.get("url"))
            .and_then(|v| v.as_str());
        out.push(NewsItem {
            id: link.clone(),
            source: "mojang".into(),
            title,
            time,
            link,
            summary: strip_html(item.get("text").and_then(|v| v.as_str()).unwrap_or(""), 440),
            image: valid_news_image(img),
            item_type: None,
            patch: None,
            body: None,
        });
    }
    out.sort_by(|a, b| b.time.cmp(&a.time));
    out.truncate(30);
    out
}

fn parse_java_patches(raw: &str) -> Vec<NewsItem> {
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let Some(entries) = val.get("entries").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in entries {
        let Some(version) = item.get("version").and_then(|v| v.as_str()) else {
            continue;
        };
        if version.is_empty() || !seen.insert(version.to_string()) {
            continue;
        }
        let Some(time) = item
            .get("date")
            .and_then(|v| v.as_str())
            .and_then(parse_date_ms)
        else {
            continue;
        };
        let title = strip_html(item.get("title").and_then(|v| v.as_str()).unwrap_or(""), 200);
        if title.is_empty() {
            continue;
        }
        let raw_type = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let lower_v = version.to_lowercase();
        let kind = if raw_type == "release" {
            "release"
        } else if lower_v.contains("-pre") {
            "preview"
        } else if lower_v.contains("-rc") {
            "candidate"
        } else {
            "snapshot"
        };
        let patch = item
            .get("contentPath")
            .and_then(|v| v.as_str())
            .filter(|p| p.starts_with("javaPatchNotes/") && p.ends_with(".json") && !p.contains(".."))
            .map(String::from);
        let img = item.get("image").and_then(|i| i.get("url")).and_then(|v| v.as_str());
        out.push(NewsItem {
            id: version.to_string(),
            source: "java".into(),
            title,
            time,
            link: UPDATE_PAGE.into(),
            summary: strip_html(
                item.get("shortText").and_then(|v| v.as_str()).unwrap_or(""),
                440,
            ),
            image: valid_news_image(img),
            item_type: Some(kind.into()),
            patch,
            body: None,
        });
    }
    out.sort_by(|a, b| b.time.cmp(&a.time));
    out.truncate(30);
    out
}

fn extract_xml_tag(block: &str, tag: &str) -> String {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    if let Some(s) = block.find(&open) {
        let after = &block[s + open.len()..];
        if let Some(e) = after.find(&close) {
            return after[..e].to_string();
        }
    }
    String::new()
}

pub fn parse_modrinth_rss(raw: &str) -> Vec<NewsItem> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut rest = raw;
    while let Some(s) = rest.find("<item>") {
        let after = &rest[s + 6..];
        let Some(e) = after.find("</item>") else {
            break;
        };
        let block = &after[..e];
        rest = &after[e + 7..];

        let title = strip_html(&extract_xml_tag(block, "title"), 200);
        let raw_link = strip_html(&extract_xml_tag(block, "link"), 400);
        let Some(link) = is_valid_news_article_url(&raw_link) else {
            continue;
        };
        let pub_date = strip_html(&extract_xml_tag(block, "pubDate"), 100);
        let Some(time) = parse_date_ms(&pub_date) else {
            continue;
        };
        if title.is_empty() || !seen.insert(link.clone()) {
            continue;
        }
        let summary = strip_html(&extract_xml_tag(block, "description"), 440);
        let raw_content = extract_xml_tag(block, "content:encoded");
        let trimmed_content = raw_content
            .trim()
            .strip_prefix("<![CDATA[")
            .and_then(|s| s.strip_suffix("]]>"))
            .unwrap_or(raw_content.trim())
            .trim();
        let body = if trimmed_content.is_empty() {
            None
        } else {
            Some(trimmed_content.chars().take(40_000).collect())
        };
        out.push(NewsItem {
            id: link.clone(),
            source: "modrinth".into(),
            title,
            time,
            link,
            summary,
            image: String::new(),
            item_type: None,
            patch: None,
            body,
        });
    }
    out.sort_by(|a, b| b.time.cmp(&a.time));
    out.truncate(30);
    out
}

fn load_cache(data_root: &Path) -> NewsCacheFile {
    let path = data_root.join("cache").join("news.json");
    fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<NewsCacheFile>(&s).ok())
        .filter(|c| c.version == 1)
        .unwrap_or(NewsCacheFile {
            version: 1,
            sources: HashMap::new(),
        })
}

fn save_cache(data_root: &Path, cache: &NewsCacheFile) {
    let path = data_root.join("cache").join("news.json");
    if let Some(p) = path.parent() {
        let _ = fs::create_dir_all(p);
    }
    let tmp = path.with_extension("json.tmp");
    if let Ok(text) = serde_json::to_string(cache) {
        if fs::write(&tmp, text).is_ok() {
            let _ = atomic_rename(&tmp, &path);
        }
    }
}

fn snapshot_value(cache: &NewsCacheFile, unavailable: Vec<String>) -> Value {
    let mut items: Vec<NewsItem> = cache
        .sources
        .values()
        .flat_map(|b| b.items.iter().cloned())
        .collect();
    items.sort_by(|a, b| b.time.cmp(&a.time));
    json!({
        "items": items,
        "unavailable": unavailable,
    })
}

pub fn get_cached_news(data_root: &Path) -> Value {
    let cache = load_cache(data_root);
    snapshot_value(&cache, Vec::new())
}

pub async fn refresh_news(data_root: &Path, force: bool) -> Value {
    let mut cache = load_cache(data_root);
    let now = now_ms();
    let client = make_http_client();
    let sources = [
        ("mojang", MOJANG_NEWS_URL),
        ("java", JAVA_PATCHES_URL),
        ("modrinth", MODRINTH_RSS_URL),
    ];

    let mut unavailable = Vec::new();
    let mut changed = false;

    for (key, url) in sources {
        let is_fresh = !force
            && cache
                .sources
                .get(key)
                .map(|b| now.saturating_sub(b.time) < FRESH_MS && !b.items.is_empty())
                .unwrap_or(false);
        if is_fresh {
            continue;
        }
        let fetched = match client.get(url).send().await {
            Ok(r) if r.status().is_success() => r.text().await.ok(),
            _ => None,
        };
        if let Some(raw) = fetched {
            let items = match key {
                "mojang" => parse_mojang_news(&raw),
                "java" => parse_java_patches(&raw),
                "modrinth" => parse_modrinth_rss(&raw),
                _ => Vec::new(),
            };
            if !items.is_empty() {
                cache.sources.insert(
                    key.to_string(),
                    SourceBucket { items, time: now },
                );
                changed = true;
                continue;
            }
        }
        unavailable.push(key.to_string());
    }

    if changed {
        save_cache(data_root, &cache);
    }
    snapshot_value(&cache, unavailable)
}

pub async fn fetch_patch_notes(data_root: &Path, id: &str) -> Result<String, String> {
    let cache = load_cache(data_root);
    let patch_path = cache
        .sources
        .get("java")
        .and_then(|b| b.items.iter().find(|it| it.id == id))
        .and_then(|it| it.patch.as_deref())
        .ok_or("找不到该版本的更新日志")?;

    let client = make_http_client();
    let val: Value = client
        .get(format!("{MOJANG_BASE}/v2/{patch_path}"))
        .send()
        .await
        .map_err(|e| format!("获取更新日志失败: {e}"))?
        .json()
        .await
        .map_err(|e| format!("解析更新日志失败: {e}"))?;

    let raw = val
        .get("body")
        .or_else(|| val.get("text"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    Ok(strip_html(raw, 20000))
}

pub async fn fetch_patch_notes_html(data_root: &Path, id: &str) -> Result<String, String> {
    let cache = load_cache(data_root);
    let patch_path = cache
        .sources
        .get("java")
        .and_then(|b| b.items.iter().find(|it| it.id == id))
        .and_then(|it| it.patch.as_deref())
        .ok_or("找不到该版本的更新日志")?;

    let client = make_http_client();
    let val: Value = client
        .get(format!("{MOJANG_BASE}/v2/{patch_path}"))
        .send()
        .await
        .map_err(|e| format!("获取更新日志失败: {e}"))?
        .json()
        .await
        .map_err(|e| format!("解析更新日志失败: {e}"))?;

    let raw = val
        .get("body")
        .or_else(|| val.get("text"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    Ok(raw.chars().take(60_000).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_modrinth_rss_and_strips_html() {
        let rss = r#"<rss><channel><item>
            <title><![CDATA[Modrinth <b>News</b> &amp; Updates]]></title>
            <link>https://modrinth.com/news/article/hello-world</link>
            <pubDate>Mon, 01 Jan 2024 12:00:00 +0000</pubDate>
            <description><![CDATA[<p>Hello <i>world</i>!</p>]]></description>
            <content:encoded><![CDATA[<h2>Update</h2><p>Full article body.</p>]]></content:encoded>
        </item></channel></rss>"#;
        let items = parse_modrinth_rss(rss);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "Modrinth News & Updates");
        assert_eq!(items[0].summary, "Hello world !");
        assert_eq!(
            items[0].body.as_deref(),
            Some("<h2>Update</h2><p>Full article body.</p>")
        );
    }
}
