use crate::download::{atomic_rename, make_http_client};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

const MAX_SKIN_BYTES: usize = 1024 * 1024;
const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
const LITTLESKIN: &str = "https://littleskin.cn";
const GALLERY_PAGE_SIZE: usize = 48;
const SOURCE_PAGE_SIZE: usize = 20;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkinItem {
    pub id: String,
    pub name: String,
    pub thumb: String,
    pub height: u32,
    pub source: String, // file | little | ely | link | custom | microsoft
    pub model: String,  // classic | slim
    #[serde(default = "default_thumb_ver")]
    pub thumb_version: u32,
}

fn default_thumb_ver() -> u32 {
    2
}

pub fn validate_skin_png(bytes: &[u8]) -> Result<u32, String> {
    if bytes.len() <= 33
        || bytes.len() > MAX_SKIN_BYTES
        || &bytes[..8] != PNG_MAGIC
        || u32::from_be_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) != 13
        || &bytes[12..16] != b"IHDR"
    {
        return Err("请选择不超过 1 MB 的 64×64 或 64×32 PNG 皮肤".into());
    }
    let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    if width != 64 || (height != 64 && height != 32) {
        return Err("皮肤尺寸应为 64×64 或 64×32".into());
    }
    Ok(height)
}

pub fn normalize_model(model: &str, height: u32) -> String {
    if height == 64 && model == "slim" {
        "slim".into()
    } else {
        "classic".into()
    }
}

fn skin_png_path(data_root: &Path, id: &str) -> Result<PathBuf, String> {
    if id.len() != 64 || !id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("皮肤编号无效".into());
    }
    Ok(data_root.join("skins").join(format!("{id}.png")))
}

pub fn save_skin_bytes(
    data_root: &Path,
    bytes: &[u8],
    name: &str,
    model: &str,
    source: &str,
) -> Result<SkinItem, String> {
    let height = validate_skin_png(bytes)?;
    let id = hex::encode(Sha256::digest(bytes));
    let dest = skin_png_path(data_root, &id)?;
    if let Some(p) = dest.parent() {
        fs::create_dir_all(p).map_err(|e| format!("无法创建皮肤目录: {e}"))?;
    }
    if !dest.is_file() {
        let tmp = dest.with_extension("png.tmp");
        fs::write(&tmp, bytes).map_err(|e| format!("保存皮肤失败: {e}"))?;
        atomic_rename(&tmp, &dest)?;
    }
    let data_url = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    );
    let clean_name: String = name.trim().chars().take(60).collect();
    Ok(SkinItem {
        id,
        name: if clean_name.is_empty() {
            "自定义皮肤".into()
        } else {
            clean_name
        },
        thumb: data_url,
        height,
        source: source.to_string(),
        model: normalize_model(model, height),
        thumb_version: 2,
    })
}

pub fn read_local_skin(data_root: &Path, id: &str) -> Result<(Vec<u8>, u32, String), String> {
    let path = skin_png_path(data_root, id)?;
    let bytes = fs::read(&path).map_err(|_| "皮肤文件已不存在".to_string())?;
    let height = validate_skin_png(&bytes)?;
    let data_url = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&bytes)
    );
    Ok((bytes, height, data_url))
}

pub fn read_skin_file(file: &Path) -> Result<Vec<u8>, String> {
    let meta = fs::metadata(file).map_err(|e| format!("无法读取皮肤文件: {e}"))?;
    if !meta.is_file() || meta.len() as usize > MAX_SKIN_BYTES {
        return Err("请选择不超过 1 MB 的本地 PNG 皮肤文件".into());
    }
    let bytes = fs::read(file).map_err(|e| format!("读取皮肤失败: {e}"))?;
    validate_skin_png(&bytes)?;
    Ok(bytes)
}

fn url_encode(s: &str) -> String {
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

pub async fn littleskin_search(keyword: &str, page: u64, order: &str) -> Result<Value, String> {
    if !matches!(order, "latest" | "favorites" | "random") {
        return Err("未知的皮肤排序方式".into());
    }
    let current = page.max(1) as usize;
    let term: String = keyword.trim().chars().take(80).collect();
    let sort = if order == "favorites" { "likes" } else { "time" };
    let start = (current - 1) * GALLERY_PAGE_SIZE;
    let first_api_page = start / SOURCE_PAGE_SIZE + 1;
    let last_api_page = (start + GALLERY_PAGE_SIZE).div_ceil(SOURCE_PAGE_SIZE);

    let client = make_http_client();
    let mut rows = Vec::new();
    let mut has_next = false;

    for p in first_api_page..=last_api_page {
        let url = format!(
            "{LITTLESKIN}/skinlib/list?filter=skin&keyword={}&sort={sort}&page={p}",
            url_encode(&term)
        );
        let resp: Value = client
            .get(&url)
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|e| format!("LittleSkin 请求失败: {e}"))?
            .json()
            .await
            .map_err(|e| format!("LittleSkin 数据解析失败: {e}"))?;

        if let Some(arr) = resp.get("data").and_then(|v| v.as_array()) {
            rows.extend(arr.iter().cloned());
        }
        has_next = !resp
            .get("next_page_url")
            .map(|v| v.is_null())
            .unwrap_or(true);
        if !has_next {
            break;
        }
    }

    let offset = start % SOURCE_PAGE_SIZE;
    let slice: Vec<Value> = rows
        .into_iter()
        .skip(offset)
        .take(GALLERY_PAGE_SIZE)
        .collect();

    let mut items = Vec::new();
    for row in slice {
        let Some(tid) = row.get("tid").and_then(|v| v.as_u64()) else {
            continue;
        };
        let visible = row.get("public").and_then(|v| v.as_bool()).unwrap_or(false);
        let t = row.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if !visible || !matches!(t.to_lowercase().as_str(), "steve" | "alex" | "skin") {
            continue;
        }
        items.push(json!({
            "id": tid.to_string(),
            "source": "little",
            "name": row.get("name").and_then(|v| v.as_str()).unwrap_or("LittleSkin 皮肤"),
            "creator": row.get("nickname").and_then(|v| v.as_str()).unwrap_or(""),
            "model": if t.eq_ignore_ascii_case("alex") { "slim" } else { "classic" },
            "thumb": format!("{LITTLESKIN}/preview/{tid}"),
            "hd": row.get("hd").and_then(|v| v.as_bool()).unwrap_or(false),
        }));
    }

    Ok(json!({
        "items": items,
        "next": has_next,
        "page": current,
        "totalPages": Value::Null,
    }))
}

pub async fn littleskin_page_count(keyword: &str) -> Result<u64, String> {
    let term: String = keyword.trim().chars().take(80).collect();
    let client = make_http_client();
    let url = format!(
        "{LITTLESKIN}/skinlib/list?filter=skin&keyword={}&sort=time&page=1",
        url_encode(&term)
    );
    let resp: Value = client
        .get(&url)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("LittleSkin 请求失败: {e}"))?
        .json()
        .await
        .map_err(|e| format!("LittleSkin 解析失败: {e}"))?;

    if let Some(total) = resp.get("total").and_then(|v| v.as_u64()) {
        return Ok(total.div_ceil(GALLERY_PAGE_SIZE as u64).max(1));
    }
    let has_next = !resp
        .get("next_page_url")
        .map(|v| v.is_null())
        .unwrap_or(true);
    Ok(if has_next { 10 } else { 1 })
}

pub async fn fetch_remote_skin(input: &Value) -> Result<(Vec<u8>, u32, String, String), String> {
    let source = input.get("source").and_then(|v| v.as_str()).unwrap_or("");
    let client = make_http_client();

    let (url, name_hint, model_hint) = match source {
        "little" => {
            let tid = input.get("id").and_then(|v| v.as_str()).ok_or("缺少皮肤 ID")?;
            let info: Value = client
                .get(format!("{LITTLESKIN}/skinlib/show/{tid}"))
                .header("Accept", "application/json")
                .send()
                .await
                .map_err(|e| format!("获取 LittleSkin 详情失败: {e}"))?
                .json()
                .await
                .map_err(|e| format!("解析 LittleSkin 详情失败: {e}"))?;
            let hash = info
                .get("hash")
                .and_then(|v| v.as_str())
                .ok_or("LittleSkin 未返回纹理哈希")?;
            let name = info
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("LittleSkin 皮肤")
                .to_string();
            let model = if info
                .get("type")
                .and_then(|v| v.as_str())
                .map(|s| s.eq_ignore_ascii_case("alex"))
                .unwrap_or(false)
            {
                "slim".to_string()
            } else {
                "classic".to_string()
            };
            (format!("{LITTLESKIN}/textures/{hash}"), name, model)
        }
        "ely" => {
            let id = input.get("id").and_then(|v| v.as_str()).ok_or("缺少玩家名")?;
            let name = input
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or(id)
                .to_string();
            let model = input
                .get("model")
                .and_then(|v| v.as_str())
                .unwrap_or("classic")
                .to_string();
            (
                format!("https://skinsystem.ely.by/textures/{}", url_encode(id)),
                name,
                model,
            )
        }
        "link" | "microsoft" => {
            let u = input
                .get("url")
                .and_then(|v| v.as_str())
                .ok_or("缺少皮肤链接")?
                .trim()
                .replace("http://", "https://");
            if !u.starts_with("https://") {
                return Err("皮肤链接必须是 HTTPS 地址".into());
            }
            let name = input
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("网络皮肤")
                .to_string();
            let model = input
                .get("model")
                .and_then(|v| v.as_str())
                .unwrap_or("classic")
                .to_string();
            (u, name, model)
        }
        _ => return Err("不支持的皮肤来源".into()),
    };

    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("下载皮肤失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("下载皮肤失败（HTTP {}）", resp.status().as_u16()));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取皮肤响应失败: {e}"))?;
    if bytes.len() > MAX_SKIN_BYTES {
        return Err("皮肤文件不能超过 1 MB".into());
    }
    let height = validate_skin_png(&bytes)?;
    Ok((
        bytes.to_vec(),
        height,
        name_hint,
        normalize_model(&model_hint, height),
    ))
}

/// Upload skin PNG to Mojang official profile API for Microsoft accounts.
pub async fn upload_mojang_skin(
    access_token: &str,
    png_bytes: Vec<u8>,
    slim: bool,
) -> Result<Option<String>, String> {
    let client = make_http_client();
    let variant = if slim { "slim" } else { "classic" };
    let file_part = reqwest::multipart::Part::bytes(png_bytes)
        .file_name("skin.png")
        .mime_str("image/png")
        .map_err(|e| e.to_string())?;
    let form = reqwest::multipart::Form::new()
        .text("variant", variant.to_string())
        .part("file", file_part);

    let resp = client
        .post("https://api.minecraftservices.com/minecraft/profile/skins")
        .bearer_auth(access_token)
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("上传正版皮肤失败: {e}"))?;

    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("上传正版皮肤失败（HTTP {code}）：{body}"));
    }

    let profile: Value = resp.json().await.unwrap_or(Value::Null);
    let skin_url = profile
        .get("skins")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .find(|s| s.get("state").and_then(|v| v.as_str()) == Some("ACTIVE"))
                .or_else(|| arr.first())
        })
        .and_then(|s| s.get("url"))
        .and_then(|v| v.as_str())
        .map(String::from);
    Ok(skin_url)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_minimal_png(width: u32, height: u32) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(PNG_MAGIC);
        out.extend_from_slice(&13u32.to_be_bytes());
        out.extend_from_slice(b"IHDR");
        out.extend_from_slice(&width.to_be_bytes());
        out.extend_from_slice(&height.to_be_bytes());
        out.extend_from_slice(&[8, 6, 0, 0, 0]);
        out.extend_from_slice(&[0u8; 4]); // CRC placeholder
        out.extend_from_slice(&[0, 0, 0, 0, b'I', b'E', b'N', b'D', 0, 0, 0, 0]);
        out
    }

    #[test]
    fn validates_and_roundtrips_skin_png() {
        let valid = make_minimal_png(64, 64);
        assert_eq!(validate_skin_png(&valid).unwrap(), 64);
        assert!(validate_skin_png(&make_minimal_png(128, 128)).is_err());

        let tmp = std::env::temp_dir().join(format!("pizza-skin-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let saved = save_skin_bytes(&tmp, &valid, "Alex", "slim", "file").unwrap();
        assert_eq!(saved.model, "slim");
        assert_eq!(saved.height, 64);

        let (bytes, h, data_url) = read_local_skin(&tmp, &saved.id).unwrap();
        assert_eq!(bytes, valid);
        assert_eq!(h, 64);
        assert!(data_url.starts_with("data:image/png;base64,"));
        let _ = fs::remove_dir_all(&tmp);
    }
}
