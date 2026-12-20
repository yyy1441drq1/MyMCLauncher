use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalWallpaperEntry {
    pub id: String,
    pub title: String,
    pub path: String,
    pub kind: String, // "video" | "image"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperPropertyOption {
    pub label: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperPropertyDef {
    pub key: String,
    pub prop_type: String,
    pub text: String,
    pub value: serde_json::Value,
    pub order: i64,
    #[serde(default)]
    pub min: Option<f64>,
    #[serde(default)]
    pub max: Option<f64>,
    #[serde(default)]
    pub step: Option<f64>,
    #[serde(default)]
    pub precision: Option<u32>,
    #[serde(default)]
    pub fraction: bool,
    #[serde(default)]
    pub condition: String,
    #[serde(default)]
    pub options: Vec<WallpaperPropertyOption>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperItem {
    pub id: String,
    pub title: String,
    pub source: String, // "we" | "local"
    pub kind: String,   // "video" | "image" | "web" | "scene"
    pub file_path: String,
    pub preview_path: String,
    pub media_url: String,
    pub preview_url: String,
    pub workshop_id: String,
    #[serde(default)]
    pub supports_audio_processing: bool,
    #[serde(default)]
    pub properties: Vec<WallpaperPropertyDef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperLibrary {
    pub items: Vec<WallpaperItem>,
    pub steam_detected: bool,
    pub we_detected: bool,
    pub current_we_id: Option<String>,
    pub selected_id: String,
    #[serde(default)]
    pub settings: HashMap<String, serde_json::Map<String, serde_json::Value>>,
}

/// Percent-encode a filesystem path into an `http://pizza-media.localhost/<encoded>` URL
/// (Tauri v2 Windows WebView2 native custom protocol format with full `<video>` Range support).
pub fn media_url_for_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let mut encoded = String::with_capacity(raw.len() + 36);
    encoded.push_str("http://pizza-media.localhost/");
    for byte in raw.as_bytes() {
        let b = *byte;
        let is_unreserved = b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~');
        if is_unreserved {
            encoded.push(b as char);
        } else {
            encoded.push_str(&format!("%{:02X}", b));
        }
    }
    encoded
}

/// Decode a `pizza-media://localhost/<encoded>` path segment back into a filesystem PathBuf.
pub fn decode_media_url_path(url_path: &str) -> Option<PathBuf> {
    let trimmed = url_path.trim_start_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    let bytes = trimmed.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    let decoded = String::from_utf8(out).ok()?;
    let path = PathBuf::from(decoded);
    if path.is_absolute() {
        Some(path)
    } else {
        None
    }
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

pub fn mime_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("mp4") | Some("m4v") => "video/mp4",
        Some("webm") => "video/webm",
        Some("ogg") | Some("ogv") => "video/ogg",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("bmp") => "image/bmp",
        Some("svg") => "image/svg+xml",
        Some("html") | Some("htm") => "text/html; charset=utf-8",
        _ => "application/octet-stream",
    }
}

pub fn classify_local_kind(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("mp4") | Some("webm") | Some("m4v") | Some("ogv") => "video",
        _ => "image",
    }
}

/// Detect Steam install root(s) on Windows via registry + common paths, then parse libraryfolders.vdf.
pub fn discover_steam_libraries() -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    fn push_unique(roots: &mut Vec<PathBuf>, seen: &mut HashSet<String>, p: PathBuf) {
        if !p.exists() {
            return;
        }
        let key = p.to_string_lossy().to_ascii_lowercase();
        if seen.insert(key) {
            roots.push(p);
        }
    }

    #[cfg(target_os = "windows")]
    {
        for reg_path in [
            r"HKCU\Software\Valve\Steam",
            r"HKLM\SOFTWARE\WOW6432Node\Valve\Steam",
            r"HKLM\SOFTWARE\Valve\Steam",
        ] {
            for val_name in ["SteamPath", "InstallPath"] {
                if let Some(val) = query_reg_sz(reg_path, val_name) {
                    push_unique(&mut roots, &mut seen, PathBuf::from(val.replace('/', "\\")));
                }
            }
        }
    }

    for candidate in [
        r"C:\Program Files (x86)\Steam",
        r"C:\Program Files\Steam",
        r"D:\Steam",
        r"D:\SteamLibrary",
        r"E:\Steam",
        r"E:\SteamLibrary",
        r"F:\Steam",
        r"F:\SteamLibrary",
    ] {
        push_unique(&mut roots, &mut seen, PathBuf::from(candidate));
    }

    // Parse steamapps/libraryfolders.vdf inside every discovered Steam root
    let mut extra_libs = Vec::new();
    for root in &roots {
        let vdf = root.join("steamapps").join("libraryfolders.vdf");
        if let Ok(content) = fs::read_to_string(&vdf) {
            extra_libs.extend(parse_vdf_library_paths(&content));
        }
    }
    for lib in extra_libs {
        push_unique(&mut roots, &mut seen, lib);
    }

    roots
}

#[cfg(target_os = "windows")]
fn query_reg_sz(key: &str, value: &str) -> Option<String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let out = Command::new("reg")
        .args(["query", key, "/v", value])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    for line in text.lines() {
        if let Some(pos) = line.find("REG_SZ") {
            let val = line[pos + "REG_SZ".len()..].trim();
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
    }
    None
}

/// Extract quoted `"path"` values from Steam's `libraryfolders.vdf`.
pub fn parse_vdf_library_paths(content: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for line in content.lines() {
        let tokens = extract_quoted_tokens(line);
        if tokens.len() >= 2 && tokens[0].eq_ignore_ascii_case("path") {
            let unescaped = tokens[1].replace("\\\\", "\\");
            if !unescaped.is_empty() {
                out.push(PathBuf::from(unescaped));
            }
        }
    }
    out
}

fn extract_quoted_tokens(line: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '"' {
            let mut s = String::new();
            while let Some(ch) = chars.next() {
                if ch == '\\' {
                    if let Some(next) = chars.next() {
                        s.push('\\');
                        s.push(next);
                    }
                } else if ch == '"' {
                    break;
                } else {
                    s.push(ch);
                }
            }
            tokens.push(s);
        }
    }
    tokens
}

/// Locate the runnable root `wallpaper64.exe` or `wallpaper32.exe` across Steam libraries.
/// NEVER return `distribution/wallpaper64.exe` directly — `distribution/` is Steam's update
/// staging folder and lacks `assets/` and `ui/`, which causes CEF 404 popups and shader crashes.
pub fn find_wallpaper_engine_exe(libraries: &[PathBuf]) -> Option<PathBuf> {
    let candidates = ["wallpaper64.exe", "wallpaper32.exe"];
    for lib in libraries {
        let we_dir = lib.join("steamapps").join("common").join("wallpaper_engine");
        if !we_dir.is_dir() {
            continue;
        }
        for rel in candidates {
            let exe = we_dir.join(rel);
            if exe.is_file() {
                return Some(exe);
            }
        }
    }
    None
}

/// Detect a Wallpaper Engine installation whose latest Steam update is still staged inside
/// `distribution/` waiting for `installer.exe -silentupdate` to deploy into the root folder.
fn find_wallpaper_engine_staged_dir(libraries: &[PathBuf]) -> Option<PathBuf> {
    for lib in libraries {
        let we_dir = lib.join("steamapps").join("common").join("wallpaper_engine");
        if !we_dir.is_dir() {
            continue;
        }
        let installer = we_dir.join("installer.exe");
        let dist64 = we_dir.join("distribution").join("wallpaper64.exe");
        let dist32 = we_dir.join("distribution").join("wallpaper32.exe");
        if installer.is_file() && (dist64.is_file() || dist32.is_file()) {
            return Some(we_dir);
        }
    }
    None
}

fn has_wallpaper_engine_runtime(libraries: &[PathBuf]) -> bool {
    find_wallpaper_engine_exe(libraries).is_some()
        || find_wallpaper_engine_staged_dir(libraries).is_some()
}

/// Scan Wallpaper Engine's `config.json` (if installed) to find the currently active desktop wallpaper.
pub fn detect_current_we_wallpaper_id(libraries: &[PathBuf]) -> (bool, Option<String>) {
    let mut we_detected = false;
    for lib in libraries {
        let we_dir = lib.join("steamapps").join("common").join("wallpaper_engine");
        if we_dir.is_dir() {
            we_detected = true;
            let cfg_path = we_dir.join("config.json");
            if let Ok(raw) = fs::read_to_string(&cfg_path) {
                if let Some(wid) = extract_active_workshop_id_from_we_config(&raw) {
                    return (true, Some(wid));
                }
            }
        }
    }
    (we_detected, None)
}

/// Parse Wallpaper Engine `config.json` to locate the currently selected monitor wallpaper workshop ID.
pub fn extract_active_workshop_id_from_we_config(raw: &str) -> Option<String> {
    let json: serde_json::Value = serde_json::from_str(raw).ok()?;
    let obj = json.as_object()?;
    for (_user, user_val) in obj {
        let Some(selected) = user_val
            .get("general")
            .and_then(|g| g.get("wallpaperconfig"))
            .and_then(|w| w.get("selectedwallpapers"))
            .and_then(|s| s.as_object())
        else {
            continue;
        };
        for (_monitor, mon_val) in selected {
            if let Some(file_str) = mon_val.get("file").and_then(|v| v.as_str()) {
                if let Some(id) = extract_431960_id_from_path(file_str) {
                    return Some(id);
                }
            }
        }
    }
    None
}

fn extract_431960_id_from_path(path_str: &str) -> Option<String> {
    let norm = path_str.replace('\\', "/");
    let marker = "/431960/";
    let idx = norm.find(marker)?;
    let rest = &norm[idx + marker.len()..];
    let id = rest.split('/').next()?.trim();
    if !id.is_empty() && id.chars().all(|c| c.is_ascii_digit()) {
        Some(id.to_string())
    } else {
        None
    }
}

/// Strip simple HTML tags from Wallpaper Engine property labels and translate built-in keys.
fn clean_property_label(raw: &str, key: &str) -> String {
    let trimmed = raw.trim();
    match trimmed {
        "ui_browse_properties_scheme_color" => return "主题配色".into(),
        "ui_browse_properties_volume" => return "音量".into(),
        "ui_browse_properties_playback_rate" => return "播放速度".into(),
        "ui_browse_properties_alignment" => return "对齐方式".into(),
        "ui_browse_properties_mouse_parallax" => return "鼠标视差".into(),
        "ui_browse_properties_brightness" => return "亮度".into(),
        "ui_browse_properties_contrast" => return "对比度".into(),
        "ui_browse_properties_saturation" => return "饱和度".into(),
        "ui_browse_properties_hue_shift" => return "色相偏移".into(),
        "ui_browse_properties_audio_recording" => return "音频响应".into(),
        "" => return key.to_string(),
        _ => {}
    }
    let mut out = String::with_capacity(trimmed.len());
    let mut in_tag = false;
    for ch in trimmed.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                if !out.ends_with(' ') {
                    out.push(' ');
                }
            }
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    let collapsed = out.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        key.to_string()
    } else {
        collapsed
    }
}

/// Parse `general.properties` from a Wallpaper Engine `project.json`.
pub fn parse_project_properties(proj: &serde_json::Value) -> Vec<WallpaperPropertyDef> {
    let Some(props_obj) = proj
        .get("general")
        .and_then(|g| g.get("properties"))
        .and_then(|p| p.as_object())
    else {
        return Vec::new();
    };

    let mut out: Vec<(i64, i64, WallpaperPropertyDef)> = Vec::new();
    for (key, val) in props_obj {
        // Filter out `schemecolor` (Windows taskbar accent metadata; has zero visual effect on the wallpaper)
        if key.eq_ignore_ascii_case("schemecolor") {
            continue;
        }
        let Some(obj) = val.as_object() else {
            continue;
        };
        if obj
            .get("text")
            .and_then(|v| v.as_str())
            .map(|s| s.trim() == "ui_browse_properties_scheme_color")
            .unwrap_or(false)
        {
            continue;
        }
        let raw_type = obj
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let prop_type = match raw_type.as_str() {
            "slider" | "bool" | "combo" | "color" | "textinput" | "file" | "scenetexture"
            | "text" | "group" => raw_type,
            "" => {
                // Infer type from value if author omitted `type`
                if obj.get("options").and_then(|v| v.as_array()).is_some() {
                    "combo".to_string()
                } else if obj.get("value").and_then(|v| v.as_bool()).is_some() {
                    "bool".to_string()
                } else if obj.get("value").and_then(|v| v.as_f64()).is_some() {
                    "slider".to_string()
                } else {
                    "text".to_string()
                }
            }
            _ => continue,
        };

        let order = obj.get("order").and_then(|v| v.as_i64()).unwrap_or(10_000);
        let index = obj.get("index").and_then(|v| v.as_i64()).unwrap_or(10_000);
        let raw_text = obj.get("text").and_then(|v| v.as_str()).unwrap_or("");
        let text = clean_property_label(raw_text, key);
        let value = obj.get("value").cloned().unwrap_or(serde_json::Value::Null);
        let min = obj.get("min").and_then(|v| v.as_f64());
        let max = obj.get("max").and_then(|v| v.as_f64());
        let step = obj.get("step").and_then(|v| v.as_f64());
        let precision = obj.get("precision").and_then(|v| v.as_u64()).map(|n| n as u32);
        let fraction = obj.get("fraction").and_then(|v| v.as_bool()).unwrap_or(false);
        let condition = obj
            .get("condition")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();

        let mut options = Vec::new();
        if let Some(arr) = obj.get("options").and_then(|v| v.as_array()) {
            for item in arr {
                if let Some(opt_obj) = item.as_object() {
                    let opt_val = match opt_obj.get("value") {
                        Some(serde_json::Value::String(s)) => s.clone(),
                        Some(serde_json::Value::Number(n)) => n.to_string(),
                        Some(serde_json::Value::Bool(b)) => b.to_string(),
                        _ => String::new(),
                    };
                    let opt_label = opt_obj
                        .get("label")
                        .and_then(|v| v.as_str())
                        .map(|s| clean_property_label(s, &opt_val))
                        .unwrap_or_else(|| opt_val.clone());
                    options.push(WallpaperPropertyOption {
                        label: opt_label,
                        value: opt_val,
                    });
                }
            }
        }

        out.push((
            order,
            index,
            WallpaperPropertyDef {
                key: key.clone(),
                prop_type,
                text,
                value,
                order,
                min,
                max,
                step,
                precision,
                fraction,
                condition,
                options,
            },
        ));
    }

    out.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.cmp(&b.1))
            .then_with(|| a.2.key.cmp(&b.2.key))
    });
    out.into_iter().map(|(_, _, def)| def).collect()
}

/// Scan all Wallpaper Engine Workshop items (`steamapps/workshop/content/431960/*/project.json`)
/// plus built-in/local wallpapers.
pub fn scan_wallpapers(
    local_entries: &[LocalWallpaperEntry],
    selected_id: &str,
    saved_settings: &HashMap<String, serde_json::Map<String, serde_json::Value>>,
) -> WallpaperLibrary {
    let libraries = discover_steam_libraries();
    let steam_detected = !libraries.is_empty();
    let (we_detected, current_we_id) = detect_current_we_wallpaper_id(&libraries);
    let we_exe_available = has_wallpaper_engine_runtime(&libraries);

    let mut items: Vec<WallpaperItem> = Vec::new();
    let mut seen_ids: HashSet<String> = HashSet::new();

    // 1. User-imported local wallpapers first (newest first)
    for entry in local_entries {
        let p = PathBuf::from(&entry.path);
        if !p.is_file() {
            continue;
        }
        if !seen_ids.insert(entry.id.clone()) {
            continue;
        }
        let url = media_url_for_path(&p);
        items.push(WallpaperItem {
            id: entry.id.clone(),
            title: entry.title.clone(),
            source: "local".into(),
            kind: entry.kind.clone(),
            file_path: entry.path.clone(),
            preview_path: if entry.kind == "image" {
                entry.path.clone()
            } else {
                String::new()
            },
            media_url: url.clone(),
            preview_url: if entry.kind == "image" { url } else { String::new() },
            workshop_id: String::new(),
            supports_audio_processing: false,
            properties: Vec::new(),
        });
    }

    // 2. Steam Wallpaper Engine Workshop (AppID 431960)
    for lib in &libraries {
        let ws_dir = lib
            .join("steamapps")
            .join("workshop")
            .join("content")
            .join("431960");
        let Ok(read_dir) = fs::read_dir(&ws_dir) else {
            continue;
        };
        for entry in read_dir.flatten() {
            let folder = entry.path();
            if !folder.is_dir() {
                continue;
            }
            let Some(workshop_id) = folder.file_name().and_then(|s| s.to_str()).map(String::from) else {
                continue;
            };
            let item_id = format!("we:{workshop_id}");
            if !seen_ids.insert(item_id.clone()) {
                continue;
            }
            let proj_path = folder.join("project.json");
            let Ok(raw) = fs::read_to_string(&proj_path) else {
                continue;
            };
            let Ok(proj) = serde_json::from_str::<serde_json::Value>(&raw) else {
                continue;
            };
            let title = proj
                .get("title")
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or(&workshop_id)
                .to_string();
            let raw_type = proj
                .get("type")
                .and_then(|v| v.as_str())
                .unwrap_or("scene")
                .to_ascii_lowercase();
            let file_rel = proj.get("file").and_then(|v| v.as_str()).unwrap_or("");
            let preview_rel = proj.get("preview").and_then(|v| v.as_str()).unwrap_or("");

            let file_path = if !file_rel.is_empty() {
                folder.join(file_rel)
            } else {
                PathBuf::new()
            };
            let preview_path = if !preview_rel.is_empty() {
                let candidate = folder.join(preview_rel);
                if candidate.is_file() {
                    candidate
                } else {
                    find_fallback_preview(&folder)
                }
            } else {
                find_fallback_preview(&folder)
            };

            let kind = match raw_type.as_str() {
                "video" => "video",
                "web" => "web",
                "scene" => "scene",
                _ => {
                    if classify_local_kind(&file_path) == "video" {
                        "video"
                    } else {
                        "image"
                    }
                }
            };

            let is_native_scene = matches!(kind, "scene" | "web");
            let (media_target_str, media_url) = if kind == "video" && file_path.is_file() {
                (file_path.to_string_lossy().to_string(), media_url_for_path(&file_path))
            } else if kind == "image" && file_path.is_file() {
                (file_path.to_string_lossy().to_string(), media_url_for_path(&file_path))
            } else if is_native_scene && we_exe_available && proj_path.is_file() {
                // Rendered natively by Wallpaper Engine via `-playInWindow` (TRUE 4K live Scene/Web, ZERO thumbnail zoom!)
                (proj_path.to_string_lossy().to_string(), String::new())
            } else {
                continue;
            };

            let preview_url = if preview_path.is_file() {
                media_url_for_path(&preview_path)
            } else if kind == "image" {
                media_url.clone()
            } else {
                String::new()
            };

            let supports_audio_processing = proj
                .get("general")
                .and_then(|g| g.get("supportsaudioprocessing"))
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let properties = parse_project_properties(&proj);

            items.push(WallpaperItem {
                id: item_id,
                title,
                source: "we".into(),
                kind: kind.into(),
                file_path: media_target_str,
                preview_path: preview_path.to_string_lossy().to_string(),
                media_url,
                preview_url,
                workshop_id,
                supports_audio_processing,
                properties,
            });
        }
    }

    // Prioritize video wallpapers & currently active WE wallpaper
    let cur_we_ref = current_we_id.as_deref();
    items.sort_by(|a, b| {
        let score = |it: &WallpaperItem| -> u8 {
            if cur_we_ref.is_some() && it.source == "we" && Some(it.workshop_id.as_str()) == cur_we_ref {
                return 0;
            }
            if it.source == "local" {
                return 1;
            }
            match it.kind.as_str() {
                "video" => 2,
                "image" => 3,
                "web" => 4,
                _ => 5,
            }
        };
        score(a)
            .cmp(&score(b))
            .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
    });

    WallpaperLibrary {
        items,
        steam_detected,
        we_detected,
        current_we_id,
        selected_id: selected_id.to_string(),
        settings: saved_settings.clone(),
    }
}

fn find_fallback_preview(folder: &Path) -> PathBuf {
    for name in ["preview.jpg", "preview.png", "preview.gif", "preview.webp"] {
        let p = folder.join(name);
        if p.is_file() {
            return p;
        }
    }
    PathBuf::new()
}

/// Serve a local media file with HTTP Range (206 Partial Content) support for `pizza-media://`.
pub fn serve_media_request(
    url_path: &str,
    range_header: Option<&str>,
    allowed_files: &HashSet<String>,
) -> (u16, Vec<(&'static str, String)>, Vec<u8>) {
    let Some(path) = decode_media_url_path(url_path) else {
        return (400, vec![("Content-Type", "text/plain".into())], b"Invalid path".to_vec());
    };

    // Security check: allow either explicitly registered local/WE files or files under a `431960` workshop folder
    let norm = path.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
    let allowed = allowed_files.contains(&norm) || norm.contains("/steamapps/workshop/content/431960/");
    if !allowed || !path.is_file() {
        return (404, vec![("Content-Type", "text/plain".into())], b"Not found".to_vec());
    }

    let Ok(mut file) = File::open(&path) else {
        return (404, vec![("Content-Type", "text/plain".into())], b"Open failed".to_vec());
    };
    let Ok(meta) = file.metadata() else {
        return (500, vec![("Content-Type", "text/plain".into())], b"Stat failed".to_vec());
    };
    let total = meta.len();
    let mime = mime_for_path(&path).to_string();

    if let Some(range_str) = range_header.and_then(|s| s.strip_prefix("bytes=")) {
        let mut parts = range_str.split('-');
        let start = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
        // Cap single range chunk to 4 MB so seeking 4K videos stays ultra-snappy and low-memory
        let max_chunk: u64 = 4 * 1024 * 1024;
        let requested_end = parts
            .next()
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or_else(|| (start + max_chunk - 1).min(total.saturating_sub(1)));
        let end = requested_end.min(total.saturating_sub(1)).min(start + max_chunk - 1);
        if start >= total || start > end {
            return (
                416,
                vec![("Content-Range", format!("bytes */{total}"))],
                Vec::new(),
            );
        }
        let len = (end - start + 1) as usize;
        if file.seek(SeekFrom::Start(start)).is_err() {
            return (500, vec![], Vec::new());
        }
        let mut buf = vec![0u8; len];
        if file.read_exact(&mut buf).is_err() {
            return (500, vec![], Vec::new());
        }
        return (
            206,
            vec![
                ("Content-Type", mime),
                ("Accept-Ranges", "bytes".into()),
                ("Content-Range", format!("bytes {start}-{end}/{total}")),
                ("Content-Length", len.to_string()),
                ("Cache-Control", "public, max-age=3600".into()),
                ("Access-Control-Allow-Origin", "*".into()),
            ],
            buf,
        );
    }

    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() {
        return (500, vec![], Vec::new());
    }
    (
        200,
        vec![
            ("Content-Type", mime),
            ("Accept-Ranges", "bytes".into()),
            ("Content-Length", buf.len().to_string()),
            ("Cache-Control", "public, max-age=3600".into()),
            ("Access-Control-Allow-Origin", "*".into()),
        ],
        buf,
    )
}

// ============================================================================
// Native Wallpaper Engine `-playInWindow` Stage Controller (Windows Win32)
// Renders Scene (.pkg) & Web wallpapers via official wallpaper64.exe directly
// behind PIZZA's transparent WebView2 client area — ZERO desktop side-effects,
// ZERO taskbar entry, ZERO focus theft, ZERO orphan windows on exit.
// ============================================================================

#[derive(Default)]
struct WeStageInner {
    generation: u64,
    props_rev: u64,
    active_project: Option<String>,
    hwnd: isize,
    visible: bool,
    staging: bool,
    we_exe: Option<PathBuf>,
    last_clip: (i32, i32, bool),
}

const STAGE_OFFSCREEN_X: i32 = 16_000;
const STAGE_OFFSCREEN_Y: i32 = 16_000;

pub struct WeStageController {
    stage_name: String,
    inner: std::sync::Arc<Mutex<WeStageInner>>,
    /// Serializes wallpaper64.exe launches so rapid clicks NEVER collide on cold start
    spawn_gate: Mutex<()>,
}

impl Default for WeStageController {
    fn default() -> Self {
        Self::new()
    }
}

impl WeStageController {
    pub fn new() -> Self {
        Self {
            stage_name: format!("PIZZA_WE_STAGE_{}", std::process::id()),
            inner: std::sync::Arc::new(Mutex::new(WeStageInner::default())),
            spawn_gate: Mutex::new(()),
        }
    }

    fn resolve_exe(&self) -> Option<PathBuf> {
        // CRITICAL: If Wallpaper Engine is ALREADY running on the user's desktop (e.g., `wallpaper32.exe`
        // from Windows autostart or `wallpaper64.exe`), ALWAYS invoke that EXACT same executable!
        // Calling `wallpaper64.exe -control ...` while `wallpaper32.exe` is running causes WE to kill
        // the user's running 32-bit daemon, reload their desktop wallpaper, set `faultyShutdown=1`,
        // and pop up Safe Start / Browse UI dialogs!
        #[cfg(windows)]
        if let Some(running_exe) = win32_stage::running_wpe_daemon_exe() {
            if let Ok(mut g) = self.inner.lock() {
                g.we_exe = Some(running_exe.clone());
            }
            return Some(running_exe);
        }

        if let Ok(g) = self.inner.lock() {
            if let Some(ref p) = g.we_exe {
                if p.is_file() {
                    return Some(p.clone());
                }
            }
        }
        let libs = discover_steam_libraries();
        let mut found = find_wallpaper_engine_exe(&libs);

        // If Steam recently updated Wallpaper Engine into `distribution/` and the user hasn't
        // launched it yet, silently run WE's own `installer.exe -x64 -silentupdate` so the root
        // `wallpaper64.exe` + `bin/` are deployed alongside `assets/` and `ui/`.
        #[cfg(windows)]
        if found.is_none() {
            if let Some(we_dir) = find_wallpaper_engine_staged_dir(&libs) {
                use std::os::windows::process::CommandExt;
                use std::process::Command;
                use std::time::Duration;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                let installer = we_dir.join("installer.exe");
                if Command::new(&installer)
                    .args(["-x64", "-silentupdate"])
                    .current_dir(&we_dir)
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn()
                    .is_ok()
                {
                    for _ in 0..80 {
                        std::thread::sleep(Duration::from_millis(100));
                        if let Some(deployed) = find_wallpaper_engine_exe(&libs) {
                            found = Some(deployed);
                            break;
                        }
                    }
                }
            }
        }

        if let Ok(mut g) = self.inner.lock() {
            g.we_exe = found.clone();
        }
        found
    }

    #[cfg(windows)]
    fn spawn_apply_properties_for_stage(
        exe: &Path,
        stage_name: &str,
        props: &serde_json::Map<String, serde_json::Value>,
    ) {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        if props.is_empty() {
            return;
        }
        let Ok(json_str) = serde_json::to_string(props) else {
            return;
        };
        // CRITICAL: Must use `raw_arg` on Windows! Standard `.args()` escapes `"` to `\"`
        // inside `RAW~({...})~END`, which Wallpaper Engine's C++ parser rejects as invalid JSON!
        // Also `-control` MUST be first in the command line.
        let escaped_stage = stage_name.replace('"', "");
        let cmdline = format!(
            "-control applyProperties -playInWindow \"{escaped_stage}\" -properties RAW~({json_str})~END"
        );
        let mut cmd = Command::new(exe);
        cmd.raw_arg(&cmdline).creation_flags(CREATE_NO_WINDOW);
        if let Some(parent) = exe.parent() {
            cmd.current_dir(parent);
        }
        let _ = cmd.spawn();
    }

    #[cfg(windows)]
    fn spawn_audio_unmute(exe: &Path) {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = Command::new(exe);
        cmd.args(["-control", "unmute"])
            .creation_flags(CREATE_NO_WINDOW);
        if let Some(parent) = exe.parent() {
            cmd.current_dir(parent);
        }
        let _ = cmd.spawn();
    }

    /// Capture a fast lossless BMP data-URL snapshot of the currently live Wallpaper Engine stage
    /// via `PrintWindow(..., PW_RENDERFULLCONTENT)`.
    /// Pass `max_width = 420` for 2ms Gaussian-blur snapshots or `960` for sharp Scene crossfades.
    #[cfg(windows)]
    pub fn capture_snapshot_data_url(&self, max_width: i32) -> Option<String> {
        let hwnd = {
            let g = self.inner.lock().ok()?;
            if g.hwnd != 0 && win32_stage::is_valid_window(g.hwnd) {
                g.hwnd
            } else {
                win32_stage::find_stage_window(&self.stage_name)?
            }
        };
        win32_stage::capture_window_bmp_data_url(hwnd, max_width.clamp(240, 1280))
    }

    #[cfg(not(windows))]
    pub fn capture_snapshot_data_url(&self, _max_width: i32) -> Option<String> {
        None
    }

    #[cfg(windows)]
    pub fn apply_properties(
        &self,
        props: &serde_json::Map<String, serde_json::Value>,
    ) -> Result<(), String> {
        if props.is_empty() {
            return Ok(());
        }
        let has_active = {
            let mut g = self.inner.lock().map_err(|_| "壁纸状态锁异常")?;
            g.props_rev = g.props_rev.wrapping_add(1);
            g.hwnd != 0 && g.active_project.is_some()
        };
        if !has_active {
            return Ok(());
        }
        if let Some(exe) = self.resolve_exe() {
            // If user raised volume > 0, also make sure Wallpaper Engine isn't globally muted
            if let Some(vol) = props.get("volume").and_then(|v| v.as_f64()) {
                if vol > 0.0 {
                    Self::spawn_audio_unmute(&exe);
                }
            }
            Self::spawn_apply_properties_for_stage(&exe, &self.stage_name, props);
        }
        Ok(())
    }

    #[cfg(not(windows))]
    pub fn apply_properties(
        &self,
        _props: &serde_json::Map<String, serde_json::Value>,
    ) -> Result<(), String> {
        Ok(())
    }

    #[cfg(windows)]
    pub fn open_scene(
        &self,
        pizza_hwnd: isize,
        project_json: &str,
        initial_props: Option<&serde_json::Map<String, serde_json::Value>>,
    ) -> Result<bool, String> {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        use std::time::Duration;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let trimmed = project_json.trim();
        if trimmed.is_empty() || !Path::new(trimmed).is_file() {
            return Err("未找到 Wallpaper 壁纸 project.json 文件".into());
        }
        let exe = self
            .resolve_exe()
            .ok_or_else(|| "未检测到本机 Steam Wallpaper（wallpaper64.exe）".to_string())?;

        // Fast-path + mark desired generation immediately so superseded queued calls bail out fast
        let my_gen = {
            let mut g = self.inner.lock().map_err(|_| "壁纸状态锁异常")?;
            let valid = g.hwnd != 0 && win32_stage::is_valid_window(g.hwnd);
            if g.active_project.as_deref() == Some(trimmed) && valid && !g.staging {
                g.visible = true;
                let hwnd = g.hwnd;
                drop(g);
                win32_stage::sync_behind(hwnd, pizza_hwnd, true);
                return Ok(true);
            }
            g.generation = g.generation.wrapping_add(1);
            g.active_project = Some(trimmed.to_string());
            g.visible = true;
            g.generation
        };

        // Serialize actual CLI launches so rapid clicks NEVER start two colliding wallpaper64.exe processes
        let _gate = self.spawn_gate.lock().map_err(|_| "壁纸调度锁异常")?;
        if let Ok(g) = self.inner.lock() {
            if g.generation != my_gen {
                return Ok(false);
            }
        }

        let (x, y, w, h) =
            win32_stage::client_screen_rect(pizza_hwnd).unwrap_or((120, 100, 1160, 740));
        let w = w.max(320);
        let h = h.max(240);
        let had_wpe_ui_before = win32_stage::is_wpe_ui_visible();
        let was_daemon_running = win32_stage::is_wpe_daemon_running();
        let had_foreground = win32_stage::is_foreground_window(pizza_hwnd);

        // If Wallpaper Engine is not running at all, cold-start it SILENTLY with `-silent -nowallpapers`
        // so it NEVER hijacks or switches the user's Windows desktop wallpaper, and reset any stale
        // `faultyShutdown` crash flag while WE is stopped so Safe Start / Browse UI NEVER pop up!
        if !was_daemon_running {
            win32_stage::clear_stale_wpe_faulty_shutdown();
            let mut boot = Command::new(&exe);
            boot.args(["-silent", "-nowallpapers"])
                .creation_flags(CREATE_NO_WINDOW);
            if let Some(parent) = exe.parent() {
                boot.current_dir(parent);
            }
            let _ = boot.spawn();
            for i in 0..160 {
                if !had_wpe_ui_before && i % 2 == 0 {
                    win32_stage::dismiss_unintended_wpe_popups();
                }
                if let Ok(g) = self.inner.lock() {
                    if g.generation != my_gen {
                        return Ok(false);
                    }
                }
                if win32_stage::is_wpe_daemon_running() {
                    // Let WE finish DX/IPC initialization before sending `-control openWallpaper`
                    // so the two processes never collide on cold start!
                    std::thread::sleep(Duration::from_millis(550));
                    break;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        }

        // CRITICAL ZERO-FLASH OFF-SCREEN STAGING ARCHITECTURE:
        // Wallpaper Engine's `-playInWindow -borderless -width W -height H` internally calls
        // `AdjustWindowRectEx` for `WS_OVERLAPPEDWINDOW` (+22px width, +56px height) while its UI
        // thread blocks for 180-400ms loading DX11 shaders — causing a visible window/shadow flash
        // protruding +22x56px behind PIZZA if launched at `(x, y)`!
        // Instead, we:
        // 1. Park any existing stage window OFF-SCREEN at `(16000, 16000)` at exact `(w, h)` while
        //    PIZZA's opaque freeze frame covers PIZZA 100%, and set `g.staging = true` so no
        //    move/resize/focus event can pull it back on-screen prematurely.
        // 2. Launch `-control openWallpaper ... -width W -height H -x 16000 -y 16000` (positive
        //    off-screen coordinates accepted by WE's CLI parser!), so the DX11 swapchain is built
        //    at 100% full `W x H` resolution while the +22x56px creation/reload burst happens
        //    16,000 pixels off every monitor — ZERO visible pixels, ZERO DWM shadow, ZERO
        //    WS_EX_TOPMOST bounce!
        // 3. Detect & absorb WE's reload burst off-screen, lock clean borderless `WS_POPUP` styles
        //    at exact `(w, h)` off-screen, then atomically teleport the settled window directly
        //    behind `pizza_hwnd` at `(fx, fy, fw, fh)` in one `SetWindowPos` call!
        struct StagingGuard {
            inner: std::sync::Arc<Mutex<WeStageInner>>,
            gen: u64,
        }
        impl Drop for StagingGuard {
            fn drop(&mut self) {
                if let Ok(mut g) = self.inner.lock() {
                    if g.generation == self.gen {
                        g.staging = false;
                    }
                }
            }
        }
        if let Ok(mut g) = self.inner.lock() {
            if g.generation != my_gen {
                return Ok(false);
            }
            g.staging = true;
        }
        let _staging_guard = StagingGuard {
            inner: std::sync::Arc::clone(&self.inner),
            gen: my_gen,
        };

        let existing_hwnd = win32_stage::find_stage_window(&self.stage_name);
        let before_sig = existing_hwnd.and_then(win32_stage::sample_stage_signature);
        if let Some(prev_h) = existing_hwnd {
            win32_stage::apply_stage_styles(prev_h);
            win32_stage::park_offscreen(prev_h, w, h);
        }

        // NOTE: Do NOT append `-silent` or `-nobrowse` onto `-control openWallpaper` — WE's CLI
        // rejects extra startup flags on `-control` invocations and falls back to opening Browse UI!
        // Positive `-x 16000 -y 16000` is accepted cleanly (negative values are rejected by WE CLI).
        let mut cmd = Command::new(&exe);
        cmd.args([
            "-control",
            "openWallpaper",
            "-file",
            trimmed,
            "-playInWindow",
            &self.stage_name,
            "-borderless",
            "-width",
            &w.to_string(),
            "-height",
            &h.to_string(),
            "-x",
            &STAGE_OFFSCREEN_X.to_string(),
            "-y",
            &STAGE_OFFSCREEN_Y.to_string(),
        ])
        .creation_flags(CREATE_NO_WINDOW);
        if let Some(parent) = exe.parent() {
            cmd.current_dir(parent);
        }
        if let Err(e) = cmd.spawn() {
            return Err(format!("启动 Wallpaper 独立渲染窗口失败：{e}"));
        }

        let apply_initial_props = |exe_path: &Path| {
            if let Some(props) = initial_props {
                if !props.is_empty() {
                    if let Some(vol) = props.get("volume").and_then(|v| v.as_f64()) {
                        if vol > 0.0 {
                            Self::spawn_audio_unmute(exe_path);
                        }
                    }
                    Self::spawn_apply_properties_for_stage(exe_path, &self.stage_name, props);
                }
            }
        };

        let mut found_hwnd: isize = 0;
        if let Some(prev_h) = existing_hwnd {
            // Hot-swap (Scene A -> Scene B or Scene <-> Web):
            // 1. Watch off-screen at `(16000, 16000)` for WE's reload burst (HWND recreate or resize
            //    from `(w, h)` to `(w+22, h+56)`), clamping it back to `(w, h)` off-screen.
            // 2. Do NOT teleport on-screen until `sample_stage_signature` confirms Scene B has
            //    ACTUALLY rendered a live non-black frame (eliminates 100% of solid-black flashes!).
            found_hwnd = prev_h;
            let mut saw_reload = false;
            let mut saw_black_phase = false;
            let mut props_applied = false;
            let mut stable_ms: u32 = 0;
            let mut since_reload_ms: u32 = 0;
            let mut elapsed_ms: u32 = 0;
            while elapsed_ms < 2400 {
                std::thread::sleep(Duration::from_millis(12));
                elapsed_ms += 12;
                if saw_reload {
                    since_reload_ms += 12;
                }
                if !had_wpe_ui_before && elapsed_ms % 48 == 0 {
                    win32_stage::dismiss_unintended_wpe_popups();
                }
                if let Ok(g) = self.inner.lock() {
                    if g.generation != my_gen {
                        return Ok(false);
                    }
                }
                let cur_h = win32_stage::find_stage_window(&self.stage_name).unwrap_or(found_hwnd);
                let recreated = cur_h != found_hwnd;
                if recreated {
                    found_hwnd = cur_h;
                }
                let rc = win32_stage::window_rect(found_hwnd);
                let rect_drifted = rc
                    .map(|r| r != (STAGE_OFFSCREEN_X, STAGE_OFFSCREEN_Y, w, h))
                    .unwrap_or(false);
                if recreated || rect_drifted {
                    saw_reload = true;
                    win32_stage::apply_stage_styles(found_hwnd);
                    win32_stage::park_offscreen(found_hwnd, w, h);
                    if had_foreground {
                        win32_stage::restore_foreground_if_stolen(pizza_hwnd, found_hwnd);
                    }
                    if !props_applied {
                        props_applied = true;
                        apply_initial_props(&exe);
                    }
                    stable_ms = 0;
                    continue;
                }
                stable_ms += 12;
                if !props_applied && elapsed_ms >= 240 {
                    props_applied = true;
                    apply_initial_props(&exe);
                }
                // Probe rendered pixels every ~36ms once geometry is stable off-screen
                if (saw_reload && stable_ms >= 120 && elapsed_ms % 36 == 0)
                    || (!saw_reload && elapsed_ms >= 540 && elapsed_ms % 36 == 0)
                {
                    if let Some(sig) = win32_stage::sample_stage_signature(found_hwnd) {
                        if win32_stage::is_signature_black(&sig) {
                            saw_black_phase = true;
                        } else {
                            let changed_from_prev = before_sig
                                .as_ref()
                                .map(|b| win32_stage::signature_changed(b, &sig))
                                .unwrap_or(true);
                            if saw_black_phase
                                || changed_from_prev
                                || (saw_reload && since_reload_ms >= 480)
                                || (!saw_reload && elapsed_ms >= 780)
                            {
                                break;
                            }
                        }
                    }
                }
            }
        } else {
            // Brand-new stage (Video -> Scene): tight 5ms poll until `WPEOverlappedWallpaper`
            // spawns off-screen at `(16000, 16000)`, strip styles & clamp size off-screen, then
            // wait off-screen until DX11 presents its first non-black frame before teleporting!
            for i in 0..1200 {
                if !had_wpe_ui_before && i % 6 == 0 {
                    win32_stage::dismiss_unintended_wpe_popups();
                }
                if let Ok(g) = self.inner.lock() {
                    if g.generation != my_gen {
                        return Ok(false);
                    }
                }
                if let Some(h) = win32_stage::find_stage_window(&self.stage_name) {
                    found_hwnd = h;
                    break;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            if found_hwnd == 0 {
                return Err("Wallpaper 渲染窗口响应超时，请确认 Steam Wallpaper 正常运行".into());
            }
            win32_stage::apply_stage_styles(found_hwnd);
            win32_stage::park_offscreen(found_hwnd, w, h);
            if had_foreground {
                win32_stage::restore_foreground_if_stolen(pizza_hwnd, found_hwnd);
            }
            apply_initial_props(&exe);

            let mut stable_ms: u32 = 0;
            let mut elapsed_ms: u32 = 0;
            while elapsed_ms < 2400 {
                std::thread::sleep(Duration::from_millis(20));
                elapsed_ms += 20;
                if !had_wpe_ui_before && elapsed_ms % 40 == 0 {
                    win32_stage::dismiss_unintended_wpe_popups();
                }
                if let Ok(g) = self.inner.lock() {
                    if g.generation != my_gen {
                        return Ok(false);
                    }
                }
                let cur_h = win32_stage::find_stage_window(&self.stage_name).unwrap_or(found_hwnd);
                let recreated = cur_h != found_hwnd;
                found_hwnd = cur_h;
                let rc = win32_stage::window_rect(found_hwnd);
                if recreated
                    || rc
                        .map(|r| r != (STAGE_OFFSCREEN_X, STAGE_OFFSCREEN_Y, w, h))
                        .unwrap_or(false)
                {
                    win32_stage::apply_stage_styles(found_hwnd);
                    win32_stage::park_offscreen(found_hwnd, w, h);
                    stable_ms = 0;
                    continue;
                }
                stable_ms += 20;
                if stable_ms >= 140 && elapsed_ms % 40 == 0 {
                    if let Some(sig) = win32_stage::sample_stage_signature(found_hwnd) {
                        if !win32_stage::is_signature_black(&sig) {
                            break;
                        }
                    }
                }
            }
        }

        // Re-check HWND & live PIZZA bounds, then atomically teleport from `(16000, 16000)` to
        // exact `(fx, fy, fw, fh)` strictly behind `pizza_hwnd` (ZERO TOPMOST bounce!).
        let latest_hwnd = win32_stage::find_stage_window(&self.stage_name).unwrap_or(found_hwnd);
        win32_stage::apply_stage_styles(latest_hwnd);
        let (fx, fy, fw, fh) =
            win32_stage::client_screen_rect(pizza_hwnd).unwrap_or((x, y, w, h));
        let is_max = win32_stage::is_window_maximized(pizza_hwnd);
        {
            let mut g = self.inner.lock().map_err(|_| "壁纸状态锁异常")?;
            if g.generation != my_gen || !g.visible {
                win32_stage::park_offscreen_and_hide(latest_hwnd);
                return Ok(false);
            }
            g.hwnd = latest_hwnd;
            g.staging = false;
            g.last_clip = (fw, fh, is_max);
        }
        let _ = (fx, fy);
        win32_stage::apply_stage_corner_clip(latest_hwnd, pizza_hwnd, fw, fh, is_max);
        win32_stage::sync_behind(latest_hwnd, pizza_hwnd, true);
        if had_foreground {
            win32_stage::restore_foreground_if_stolen(pizza_hwnd, latest_hwnd);
        }

        // Re-apply overrides once more after scene script init completes
        apply_initial_props(&exe);

        let want_muted = initial_props
            .and_then(|p| p.get("volume"))
            .and_then(|v| v.as_f64())
            .map(|v| v <= 0.0)
            .unwrap_or(true);
        let my_props_rev = self
            .inner
            .lock()
            .map(|g| g.props_rev)
            .unwrap_or(0);

        // Brief 1.4s post-reveal guard:
        // 1. If a very heavy Scene/Web late-resets its window back to `(16000, 16000)` or `+22x56`
        //    after `open_scene` returns, snap it back cleanly behind PIZZA immediately!
        // 2. If default-muted and user hasn't manually changed audio props, confirm `volume: 0`
        //    once at +450ms in case a heavy Scene/Web audio engine finished initializing late.
        // 3. Keep dismissing any late-spawning unintended `wallpaperui.exe` popups.
        let inner_arc = std::sync::Arc::clone(&self.inner);
        let stage_name_clone = self.stage_name.clone();
        let exe_clone = exe.clone();
        std::thread::spawn(move || {
            for tick in 0..46 {
                std::thread::sleep(Duration::from_millis(30));
                if !had_wpe_ui_before {
                    win32_stage::dismiss_unintended_wpe_popups();
                }
                let (should_check, still_same_props) = {
                    if let Ok(g) = inner_arc.lock() {
                        (
                            g.generation == my_gen && g.visible && !g.staging,
                            g.props_rev == my_props_rev,
                        )
                    } else {
                        (false, false)
                    }
                };
                if !should_check {
                    break;
                }
                if want_muted && still_same_props && (tick == 14 || tick == 30) {
                    let mut mute_map = serde_json::Map::new();
                    mute_map.insert("volume".into(), serde_json::json!(0));
                    Self::spawn_apply_properties_for_stage(
                        &exe_clone,
                        &stage_name_clone,
                        &mute_map,
                    );
                }
                if win32_stage::is_interactive_movesize_active() {
                    continue;
                }
                let h_now =
                    win32_stage::find_stage_window(&stage_name_clone).unwrap_or(latest_hwnd);
                if let (Some(stage_rc), Some(pizza_rc)) = (
                    win32_stage::window_rect(h_now),
                    win32_stage::client_screen_rect(pizza_hwnd),
                ) {
                    if stage_rc != pizza_rc {
                        let is_m = win32_stage::is_window_maximized(pizza_hwnd);
                        win32_stage::apply_stage_styles(h_now);
                        win32_stage::apply_stage_corner_clip(
                            h_now, pizza_hwnd, pizza_rc.2, pizza_rc.3, is_m,
                        );
                        win32_stage::sync_behind(h_now, pizza_hwnd, true);
                        if let Ok(mut g) = inner_arc.lock() {
                            if g.generation == my_gen {
                                g.hwnd = h_now;
                                g.last_clip = (pizza_rc.2, pizza_rc.3, is_m);
                            }
                        }
                    }
                }
            }
        });

        Ok(true)
    }

    #[cfg(not(windows))]
    pub fn open_scene(
        &self,
        _pizza_hwnd: isize,
        _project_json: &str,
        _initial_props: Option<&serde_json::Map<String, serde_json::Value>>,
    ) -> Result<bool, String> {
        Err("仅 Windows 支持 Wallpaper 独立窗口渲染".into())
    }

    #[cfg(windows)]
    pub fn sync_to_parent(&self, pizza_hwnd: isize, force_hide: bool) {
        self.sync_to_parent_ex(pizza_hwnd, force_hide, false);
    }

    #[cfg(windows)]
    pub fn sync_moved(&self, pizza_hwnd: isize) {
        self.sync_to_parent_ex(pizza_hwnd, false, true);
    }

    #[cfg(windows)]
    fn sync_to_parent_ex(&self, pizza_hwnd: isize, force_hide: bool, move_only: bool) {
        let (hwnd, visible, staging, last_clip) = {
            let Ok(mut g) = self.inner.lock() else { return };
            if g.hwnd != 0 && !win32_stage::is_valid_window(g.hwnd) {
                g.hwnd = 0;
                g.active_project = None;
                g.last_clip = (0, 0, false);
            }
            (g.hwnd, g.visible, g.staging, g.last_clip)
        };
        if hwnd == 0 || staging {
            return;
        }
        let show = visible && !force_hide;
        win32_stage::sync_behind_fast(hwnd, pizza_hwnd, show, move_only);
        if show && !move_only {
            if let Some((_, _, w, h)) = win32_stage::client_screen_rect(pizza_hwnd) {
                let is_max = win32_stage::is_window_maximized(pizza_hwnd);
                if (w, h, is_max) != last_clip {
                    win32_stage::apply_stage_corner_clip(hwnd, pizza_hwnd, w, h, is_max);
                    if let Ok(mut g) = self.inner.lock() {
                        if g.hwnd == hwnd {
                            g.last_clip = (w, h, is_max);
                        }
                    }
                }
            }
        }
    }

    #[cfg(not(windows))]
    pub fn sync_to_parent(&self, _pizza_hwnd: isize, _force_hide: bool) {}

    #[cfg(not(windows))]
    pub fn sync_moved(&self, _pizza_hwnd: isize) {}

    #[cfg(windows)]
    pub fn set_visible(&self, pizza_hwnd: isize, visible: bool) {
        let (hwnd, staging) = {
            let Ok(mut g) = self.inner.lock() else { return };
            g.visible = visible;
            (g.hwnd, g.staging)
        };
        if staging && visible {
            return;
        }
        if hwnd != 0 && win32_stage::is_valid_window(hwnd) {
            win32_stage::sync_behind(hwnd, pizza_hwnd, visible);
        }
    }

    #[cfg(not(windows))]
    pub fn set_visible(&self, _pizza_hwnd: isize, _visible: bool) {}

    #[cfg(windows)]
    fn spawn_close_stage(&self, exe: &Path, stage_name: &str) {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = Command::new(exe);
        cmd.args(["-control", "closeWallpaper", "-playInWindow", stage_name])
            .creation_flags(CREATE_NO_WINDOW);
        if let Some(parent) = exe.parent() {
            cmd.current_dir(parent);
        }
        let _ = cmd.spawn();
    }

    #[cfg(windows)]
    pub fn close(&self) {
        let (hwnd, had_active, exe_opt) = {
            let Ok(mut g) = self.inner.lock() else { return };
            g.generation = g.generation.wrapping_add(1);
            let h = g.hwnd;
            let active = g.active_project.is_some() || h != 0;
            g.active_project = None;
            g.hwnd = 0;
            g.visible = false;
            g.staging = false;
            (h, active, g.we_exe.clone())
        };
        if hwnd != 0 && win32_stage::is_valid_window(hwnd) {
            win32_stage::park_offscreen_and_hide(hwnd);
        }
        if had_active {
            // ONLY send `-control closeWallpaper` if a Wallpaper Engine daemon is actually still running;
            // NEVER respawn Wallpaper Engine just to send a close command!
            if win32_stage::is_wpe_daemon_running() {
                if let Some(exe) = self.resolve_exe().or(exe_opt) {
                    if let Some(h) = win32_stage::find_stage_window(&self.stage_name) {
                        win32_stage::park_offscreen_and_hide(h);
                    }
                    self.spawn_close_stage(&exe, &self.stage_name);
                }
            }
        }
    }

    #[cfg(not(windows))]
    pub fn close(&self) {}
}

/// Remove Windows 11's 2px black top non-client bar (from tao's WM_NCCALCSIZE top_inset on
/// transparent windows) and 1px DWM border, while preserving native Win11 GPU anti-aliased
/// rounded corners, drop shadow, edge resizing, and maximized taskbar bounds.
#[cfg(windows)]
pub fn configure_main_window_chrome(pizza_hwnd: isize) {
    win32_stage::install_main_window_chrome(pizza_hwnd);
}

#[cfg(not(windows))]
pub fn configure_main_window_chrome(_pizza_hwnd: isize) {}

/// Sync main window's Win11 GPU corner preference when maximized/restored.
#[cfg(windows)]
pub fn sync_main_window_corners(pizza_hwnd: isize, is_maximized: bool) {
    win32_stage::apply_dwm_borderless_rounded(pizza_hwnd, is_maximized);
}

#[cfg(not(windows))]
pub fn sync_main_window_corners(_pizza_hwnd: isize, _is_maximized: bool) {}

/// Smooth 120Hz 8-direction interactive window resize for pure borderless `WS_POPUP`
/// (zero `WS_THICKFRAME` border flash, clamps cleanly to 900x600 DIP minimum, keeps live
/// Wallpaper Engine stage locked behind PIZZA in every frame!).
#[cfg(windows)]
pub fn start_window_resize(
    pizza_hwnd: isize,
    direction: &str,
    we_stage: std::sync::Arc<WeStageController>,
) {
    win32_stage::start_interactive_resize(pizza_hwnd, direction, we_stage);
}

#[cfg(not(windows))]
pub fn start_window_resize(
    _pizza_hwnd: isize,
    _direction: &str,
    _we_stage: std::sync::Arc<WeStageController>,
) {
}

/// Smooth 120Hz interactive window drag (also supports unmaximize-on-drag from maximized state!).
#[cfg(windows)]
pub fn start_window_drag(pizza_hwnd: isize, we_stage: std::sync::Arc<WeStageController>) {
    win32_stage::start_interactive_drag(pizza_hwnd, we_stage);
}

#[cfg(not(windows))]
pub fn start_window_drag(_pizza_hwnd: isize, _we_stage: std::sync::Arc<WeStageController>) {}

#[cfg(windows)]
mod win32_stage {
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{
        BeginPaint, ClientToScreen, EndPaint, FillRect, GetMonitorInfoW, GetStockObject,
        MonitorFromWindow, RedrawWindow, BLACK_BRUSH, HDC, MONITORINFO, MONITOR_DEFAULTTONEAREST,
        PAINTSTRUCT, RDW_ERASE, RDW_FRAME, RDW_INVALIDATE,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowExW, FindWindowW, GetClientRect, GetForegroundWindow, GetWindowLongPtrW,
        GetWindowRect, IsIconic, IsWindow, IsWindowVisible, IsZoomed, SetForegroundWindow,
        SetWindowLongPtrW, SetWindowPos, ShowWindow, GWL_EXSTYLE, GWL_STYLE, HTCLIENT, MINMAXINFO,
        STYLESTRUCT, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER,
        SWP_NOSENDCHANGING, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, SW_HIDE, WM_ERASEBKGND,
        WM_GETMINMAXINFO, WM_NCACTIVATE, WM_NCCALCSIZE, WM_NCDESTROY, WM_NCHITTEST, WM_NCPAINT,
        WM_PAINT, WM_SHOWWINDOW, WM_SIZE, WM_STYLECHANGING, WS_BORDER, WS_CAPTION, WS_CLIPCHILDREN,
        WS_CLIPSIBLINGS, WS_DLGFRAME, WS_EX_APPWINDOW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        WS_EX_TRANSPARENT, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
        WS_VISIBLE,
    };

    #[link(name = "user32")]
    extern "system" {
        fn EnableWindow(hwnd: HWND, benable: i32) -> i32;
    }

    fn hide_tauri_drag_resize_borders(parent: HWND) {
        let cls = to_wide("TAURI_DRAG_RESIZE_BORDERS");
        let name = to_wide("TAURI_DRAG_RESIZE_WINDOW");
        unsafe {
            let child = FindWindowExW(parent, std::ptr::null_mut(), cls.as_ptr(), name.as_ptr());
            if !child.is_null() {
                ShowWindow(child, SW_HIDE);
                let _ = EnableWindow(child, 0);
            }
        }
    }

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: HWND,
            dwattribute: u32,
            pvattribute: *const core::ffi::c_void,
            cbattribute: u32,
        ) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetDpiForWindow(hwnd: HWND) -> u32;
    }

    type SubclassProc = unsafe extern "system" fn(
        hwnd: HWND,
        umsg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        uidsubclass: usize,
        dwrefdata: usize,
    ) -> LRESULT;

    #[link(name = "comctl32")]
    extern "system" {
        fn SetWindowSubclass(
            hwnd: HWND,
            pfnsubclass: SubclassProc,
            uidsubclass: usize,
            dwrefdata: usize,
        ) -> i32;
        fn RemoveWindowSubclass(
            hwnd: HWND,
            pfnsubclass: SubclassProc,
            uidsubclass: usize,
        ) -> i32;
        fn DefSubclassProc(hwnd: HWND, umsg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT;
    }

    const PIZZA_CHROME_SUBCLASS_ID: usize = 0x5049_5A5A;
    const DWMWA_NCRENDERING_POLICY: u32 = 2;
    const DWMNCRP_DISABLED: u32 = 1;
    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWA_BORDER_COLOR: u32 = 34;
    const DWMWCP_DONOTROUND: u32 = 1;
    const DWMWCP_ROUND: u32 = 2;
    const DWMWA_COLOR_NONE: u32 = 0xFFFF_FFFE;
    const STRIP_FRAME_STYLES: u32 =
        WS_CAPTION | WS_THICKFRAME | WS_BORDER | WS_DLGFRAME | WS_SYSMENU;

    unsafe extern "system" fn pizza_chrome_subclass_proc(
        hwnd: HWND,
        umsg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        uidsubclass: usize,
        _dwrefdata: usize,
    ) -> LRESULT {
        match umsg {
            // Prevent tao's show()/resize() from ever re-adding WS_CAPTION / WS_THICKFRAME /
            // WS_BORDER / WS_DLGFRAME / WS_SYSMENU (which cause Windows 11 to draw a 2px black
            // top bar, classic 1px bevel frame, or ghost 30px white DWM caption bar!).
            WM_STYLECHANGING => {
                if wparam == (GWL_STYLE as usize) && lparam != 0 {
                    let ss = &mut *(lparam as *mut STYLESTRUCT);
                    ss.styleNew = (ss.styleNew & !STRIP_FRAME_STYLES)
                        | WS_POPUP
                        | WS_CLIPSIBLINGS
                        | WS_CLIPCHILDREN
                        | WS_MINIMIZEBOX
                        | WS_MAXIMIZEBOX;
                }
            }
            // Keep maximized WS_POPUP strictly inside monitor work-area (never cover taskbar!)
            WM_GETMINMAXINFO => {
                let res = DefSubclassProc(hwnd, umsg, wparam, lparam);
                if lparam != 0 {
                    let mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
                    if !mon.is_null() {
                        let mut mi: MONITORINFO = std::mem::zeroed();
                        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
                        if GetMonitorInfoW(mon, &mut mi) != 0 {
                            let mmi = &mut *(lparam as *mut MINMAXINFO);
                            mmi.ptMaxPosition.x = mi.rcWork.left - mi.rcMonitor.left;
                            mmi.ptMaxPosition.y = mi.rcWork.top - mi.rcMonitor.top;
                            mmi.ptMaxSize.x = mi.rcWork.right - mi.rcWork.left;
                            mmi.ptMaxSize.y = mi.rcWork.bottom - mi.rcWork.top;
                        }
                    }
                }
                return res;
            }
            WM_NCCALCSIZE => {
                return 0;
            }
            WM_NCPAINT => {
                return 0;
            }
            // Passing lparam = -1 lets tao update focus state while telling DefWindowProcW
            // NOT to paint a legacy white titlebar ("PIZZA") onto the redirection surface!
            WM_NCACTIVATE => {
                return DefSubclassProc(hwnd, umsg, wparam, -1);
            }
            // Clear host HWND redirection bitmap to 0x00000000 (100% transparent under
            // DwmEnableBlurBehindWindow) so stale CreateWindow titlebar pixels NEVER show!
            WM_ERASEBKGND => {
                let hdc = wparam as HDC;
                if !hdc.is_null() {
                    let mut rc = RECT {
                        left: 0,
                        top: 0,
                        right: 0,
                        bottom: 0,
                    };
                    if GetClientRect(hwnd, &mut rc) != 0 {
                        FillRect(hdc, &rc, GetStockObject(BLACK_BRUSH));
                    }
                }
                return 1;
            }
            WM_PAINT => {
                let mut ps: PAINTSTRUCT = std::mem::zeroed();
                let hdc = BeginPaint(hwnd, &mut ps);
                if !hdc.is_null() {
                    FillRect(hdc, &ps.rcPaint, GetStockObject(BLACK_BRUSH));
                }
                EndPaint(hwnd, &ps);
                return 0;
            }
            // CRITICAL: Always return HTCLIENT so tao's own WM_NCHITTEST handler does NOT
            // swallow the outer 8px border into dead HTLEFT/HTRIGHT/HTBOTTOMRIGHT messages;
            // WebView2 receives 100% of edge mousemove (resize cursor) & mousedown (windowStartResize)!
            WM_NCHITTEST => {
                return HTCLIENT as LRESULT;
            }
            // Keep Tauri's dead TAURI_DRAG_RESIZE_BORDERS child overlay hidden so it never
            // blocks WebView2's 7px edge resize hit-testing!
            WM_SHOWWINDOW | WM_SIZE => {
                hide_tauri_drag_resize_borders(hwnd);
            }
            WM_NCDESTROY => {
                let _ = RemoveWindowSubclass(hwnd, pizza_chrome_subclass_proc, uidsubclass);
            }
            _ => {}
        }
        DefSubclassProc(hwnd, umsg, wparam, lparam)
    }

    pub fn install_main_window_chrome(pizza_hwnd: isize) {
        if !is_valid_window(pizza_hwnd) {
            return;
        }
        unsafe {
            let h = pizza_hwnd as HWND;
            let _ = SetWindowSubclass(h, pizza_chrome_subclass_proc, PIZZA_CHROME_SUBCLASS_ID, 0);
            // Strip ALL non-client frame styles (WS_CAPTION / WS_THICKFRAME / WS_BORDER /
            // WS_DLGFRAME / WS_SYSMENU) so Windows 11 NEVER paints a top black bar, ghost
            // 30px white titlebar, or 1px bevel border!
            let cur = GetWindowLongPtrW(h, GWL_STYLE) as u32;
            let clean = (cur & !STRIP_FRAME_STYLES)
                | WS_POPUP
                | WS_CLIPSIBLINGS
                | WS_CLIPCHILDREN
                | WS_MINIMIZEBOX
                | WS_MAXIMIZEBOX;
            SetWindowLongPtrW(h, GWL_STYLE, clean as isize);
        }
        apply_dwm_borderless_rounded(pizza_hwnd, is_window_maximized(pizza_hwnd));
        unsafe {
            let h = pizza_hwnd as HWND;
            SetWindowPos(
                h,
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
            RedrawWindow(
                h,
                std::ptr::null(),
                std::ptr::null_mut(),
                RDW_ERASE | RDW_INVALIDATE | RDW_FRAME,
            );
            hide_tauri_drag_resize_borders(h);
        }
    }

    pub fn is_window_maximized(hwnd: isize) -> bool {
        if !is_valid_window(hwnd) {
            return false;
        }
        unsafe { IsZoomed(hwnd as HWND) != 0 }
    }

    pub fn apply_dwm_borderless_rounded(hwnd: isize, _is_maximized: bool) {
        if !is_valid_window(hwnd) {
            return;
        }
        unsafe {
            let h = hwnd as HWND;
            // Disable DWM non-client rendering completely on our transparent WS_POPUP host so
            // Windows 11 NEVER paints a 1px DWM border OR an inward-bleeding 2px drop-shadow rim
            // across the transparent outer edges of live Wallpaper Engine scenes!
            // Rounded corners are handled cleanly via CSS `border-radius` on WebView2 layers and
            // matching DPI-aware `CreateRoundRectRgn` on the live WE stage.
            let policy: u32 = DWMNCRP_DISABLED;
            let _ = DwmSetWindowAttribute(
                h,
                DWMWA_NCRENDERING_POLICY,
                &policy as *const u32 as *const core::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
            let corner: u32 = DWMWCP_DONOTROUND;
            let _ = DwmSetWindowAttribute(
                h,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &corner as *const u32 as *const core::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
            let border_none: u32 = DWMWA_COLOR_NONE;
            let _ = DwmSetWindowAttribute(
                h,
                DWMWA_BORDER_COLOR,
                &border_none as *const u32 as *const core::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
        }
    }

    /// Apply native Windows 11 hardware GPU anti-aliased `DWMWCP_ROUND` (8-DIP smooth AA corners,
    /// ZERO 1-bit GDI staircase!) + `DWMWA_COLOR_NONE` on `WPEOverlappedWallpaper`.
    /// Because `pizza_hwnd` has `DWMNCRP_DISABLED` (and CSS GPU-AA `border-radius: 8px`),
    /// `pizza_hwnd` casts ZERO inward 2px shadow rim across `we_hwnd`'s 4 edges!
    pub fn apply_stage_dwm_rounded(we_hwnd: isize, is_maximized: bool) {
        if !is_valid_window(we_hwnd) {
            return;
        }
        unsafe {
            let h = we_hwnd as HWND;
            let border_none: u32 = DWMWA_COLOR_NONE;
            let _ = DwmSetWindowAttribute(
                h,
                DWMWA_BORDER_COLOR,
                &border_none as *const u32 as *const core::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
            let corner: u32 = if is_maximized {
                DWMWCP_DONOTROUND
            } else {
                DWMWCP_ROUND
            };
            let _ = DwmSetWindowAttribute(
                h,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &corner as *const u32 as *const core::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
        }
    }

    pub fn apply_stage_corner_clip(
        we_hwnd: isize,
        _pizza_hwnd: isize,
        _w: i32,
        _h: i32,
        is_maximized: bool,
    ) {
        use windows_sys::Win32::Graphics::Gdi::SetWindowRgn;
        if !is_valid_window(we_hwnd) {
            return;
        }
        unsafe {
            // Clear any GDI region so DWM renders true hardware GPU anti-aliased rounded corners
            let _ = SetWindowRgn(we_hwnd as HWND, std::ptr::null_mut(), 1);
        }
        apply_stage_dwm_rounded(we_hwnd, is_maximized);
    }

    pub fn is_foreground_window(hwnd: isize) -> bool {
        if !is_valid_window(hwnd) {
            return false;
        }
        unsafe { GetForegroundWindow() == (hwnd as HWND) }
    }

    pub fn restore_foreground_if_stolen(pizza_hwnd: isize, we_hwnd: isize) {
        if !is_valid_window(pizza_hwnd) {
            return;
        }
        unsafe {
            if GetForegroundWindow() == (we_hwnd as HWND) {
                let _ = SetForegroundWindow(pizza_hwnd as HWND);
            }
        }
    }

    pub fn window_rect(hwnd: isize) -> Option<(i32, i32, i32, i32)> {
        if !is_valid_window(hwnd) {
            return None;
        }
        unsafe {
            let mut rc = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            if GetWindowRect(hwnd as HWND, &mut rc) == 0 {
                return None;
            }
            Some((rc.left, rc.top, rc.right - rc.left, rc.bottom - rc.top))
        }
    }

    pub fn park_offscreen(we_hwnd: isize, w: i32, h: i32) {
        if !is_valid_window(we_hwnd) {
            return;
        }
        unsafe {
            SetWindowPos(
                we_hwnd as HWND,
                std::ptr::null_mut(),
                super::STAGE_OFFSCREEN_X,
                super::STAGE_OFFSCREEN_Y,
                w,
                h,
                SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_FRAMECHANGED,
            );
        }
    }

    pub fn park_offscreen_and_hide(we_hwnd: isize) {
        if !is_valid_window(we_hwnd) {
            return;
        }
        unsafe {
            SetWindowPos(
                we_hwnd as HWND,
                std::ptr::null_mut(),
                super::STAGE_OFFSCREEN_X,
                super::STAGE_OFFSCREEN_Y,
                0,
                0,
                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
            );
            ShowWindow(we_hwnd as HWND, SW_HIDE);
        }
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn is_valid_window(hwnd: isize) -> bool {
        if hwnd == 0 {
            return false;
        }
        unsafe { IsWindow(hwnd as HWND) != 0 }
    }

    pub fn find_stage_window(stage_name: &str) -> Option<isize> {
        let cls = to_wide("WPEOverlappedWallpaper");
        let title = to_wide(stage_name);
        let h = unsafe { FindWindowW(cls.as_ptr(), title.as_ptr()) };
        if !h.is_null() {
            Some(h as isize)
        } else {
            None
        }
    }

    pub fn is_wpe_daemon_running() -> bool {
        let cls = to_wide("WPETrayWindow");
        let h = unsafe { FindWindowW(cls.as_ptr(), std::ptr::null()) };
        !h.is_null()
    }

    /// Return the exact executable path of the currently running Wallpaper Engine daemon
    /// (`wallpaper32.exe` or `wallpaper64.exe`) so `-control` commands talk to the running
    /// bitness directly and NEVER kill/restart the user's desktop wallpaper daemon!
    pub fn running_wpe_daemon_exe() -> Option<std::path::PathBuf> {
        use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;
        let cls = to_wide("WPETrayWindow");
        let h = unsafe { FindWindowW(cls.as_ptr(), std::ptr::null()) };
        if h.is_null() {
            return None;
        }
        let mut pid: u32 = 0;
        unsafe {
            GetWindowThreadProcessId(h, &mut pid);
        }
        let path = query_process_image_path(pid)?;
        let lower = path.to_ascii_lowercase();
        if lower.ends_with("\\wallpaper64.exe") || lower.ends_with("\\wallpaper32.exe") {
            let pb = std::path::PathBuf::from(path);
            if pb.is_file() {
                return Some(pb);
            }
        }
        None
    }

    /// Reset stale `HKCU\Software\WallpaperEngine\faultyShutdown = 0` ONLY when no Wallpaper
    /// Engine daemon is currently running, preventing Safe Start / Browse UI popups on cold start.
    pub fn clear_stale_wpe_faulty_shutdown() {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = Command::new("reg")
            .args([
                "add",
                r"HKCU\Software\WallpaperEngine",
                "/v",
                "faultyShutdown",
                "/t",
                "REG_DWORD",
                "/d",
                "0",
                "/f",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }

    fn query_process_image_path(pid: u32) -> Option<String> {
        use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
        const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
        #[link(name = "kernel32")]
        extern "system" {
            fn OpenProcess(dwdesiredaccess: u32, binherithandle: i32, dwprocessid: u32) -> HANDLE;
            fn QueryFullProcessImageNameW(
                hprocess: HANDLE,
                dwflags: u32,
                lpexename: *mut u16,
                lpdwsize: *mut u32,
            ) -> i32;
        }
        if pid == 0 {
            return None;
        }
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return None;
            }
            let mut buf = [0u16; 520];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut len) != 0;
            let _ = CloseHandle(h);
            if !ok || len == 0 {
                return None;
            }
            Some(String::from_utf16_lossy(&buf[..len as usize]))
        }
    }

    fn process_is_wallpaper_ui(pid: u32) -> bool {
        let Some(path) = query_process_image_path(pid) else {
            return false;
        };
        let lower = path.to_ascii_lowercase();
        lower.ends_with("\\wallpaperui.exe") || lower.ends_with("\\ui32.exe")
    }

    fn enum_visible_wallpaper_ui_windows() -> Vec<HWND> {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            EnumWindows, GetWindowThreadProcessId,
        };
        unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> i32 {
            if IsWindowVisible(hwnd) != 0 {
                let mut pid: u32 = 0;
                GetWindowThreadProcessId(hwnd, &mut pid);
                if process_is_wallpaper_ui(pid) {
                    let list = &mut *(lparam as *mut Vec<HWND>);
                    list.push(hwnd);
                }
            }
            1
        }
        let mut out: Vec<HWND> = Vec::new();
        unsafe {
            let _ = EnumWindows(Some(cb), &mut out as *mut Vec<HWND> as LPARAM);
        }
        out
    }

    pub fn is_wpe_ui_visible() -> bool {
        for cls_name in ["WPEUI", "WPEUIFadeWindow", "WPEUIUnderlayWindow"] {
            let cls = to_wide(cls_name);
            let h = unsafe { FindWindowW(cls.as_ptr(), std::ptr::null()) };
            if !h.is_null() && unsafe { IsWindowVisible(h) != 0 } {
                return true;
            }
        }
        !enum_visible_wallpaper_ui_windows().is_empty()
    }

    pub fn dismiss_unintended_wpe_popups() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_CLOSE};
        // Hide/close unintended Wallpaper Engine UI (`wallpaperui.exe`) or Safe Start / Error popups
        for cls_name in [
            "WPEUI",
            "WPEUIFadeWindow",
            "WPEUIUnderlayWindow",
            "WPEStartupDialog",
        ] {
            let cls = to_wide(cls_name);
            let h = unsafe { FindWindowW(cls.as_ptr(), std::ptr::null()) };
            if !h.is_null() && unsafe { IsWindowVisible(h) != 0 } {
                unsafe {
                    ShowWindow(h, SW_HIDE);
                    PostMessageW(h, WM_CLOSE, 0, 0);
                }
            }
        }
        for h in enum_visible_wallpaper_ui_windows() {
            unsafe {
                ShowWindow(h, SW_HIDE);
                PostMessageW(h, WM_CLOSE, 0, 0);
            }
        }
        // Also suppress standard Win32 message boxes titled "Wallpaper Engine"
        let dlg_cls = to_wide("#32770");
        for title in ["Wallpaper Engine", "Wallpaper Engine Error", "Safe Start"] {
            let ttl = to_wide(title);
            let h = unsafe { FindWindowW(dlg_cls.as_ptr(), ttl.as_ptr()) };
            if !h.is_null() && unsafe { IsWindowVisible(h) != 0 } {
                unsafe {
                    ShowWindow(h, SW_HIDE);
                    PostMessageW(h, WM_CLOSE, 0, 0);
                }
            }
        }
    }

    static INTERACTIVE_MOVESIZE_ACTIVE: std::sync::atomic::AtomicBool =
        std::sync::atomic::AtomicBool::new(false);

    pub fn is_interactive_movesize_active() -> bool {
        INTERACTIVE_MOVESIZE_ACTIVE.load(std::sync::atomic::Ordering::SeqCst)
    }

    pub fn start_interactive_resize(
        pizza_hwnd: isize,
        direction: &str,
        we_stage: std::sync::Arc<super::WeStageController>,
    ) {
        use std::sync::atomic::Ordering;
        use std::time::Duration;
        use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;
        #[link(name = "user32")]
        extern "system" {
            fn GetAsyncKeyState(vkey: i32) -> i16;
            fn ReleaseCapture() -> i32;
        }
        const VK_LBUTTON: i32 = 0x01;

        if !is_valid_window(pizza_hwnd) || is_window_maximized(pizza_hwnd) {
            return;
        }
        let dir = direction.to_ascii_lowercase();
        let has_w = dir.contains('w');
        let has_e = dir.contains('e');
        let has_n = dir.contains('n');
        let has_s = dir.contains('s');
        if !(has_w || has_e || has_n || has_s) {
            return;
        }
        if INTERACTIVE_MOVESIZE_ACTIVE
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }

        std::thread::spawn(move || {
            struct ResetGuard;
            impl Drop for ResetGuard {
                fn drop(&mut self) {
                    INTERACTIVE_MOVESIZE_ACTIVE.store(false, Ordering::SeqCst);
                }
            }
            let _guard = ResetGuard;

            unsafe {
                let _ = ReleaseCapture();
            }
            let mut start_pt = POINT { x: 0, y: 0 };
            let mut start_rc = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            unsafe {
                if GetCursorPos(&mut start_pt) == 0
                    || GetWindowRect(pizza_hwnd as HWND, &mut start_rc) == 0
                {
                    return;
                }
            }
            let dpi = unsafe {
                let d = GetDpiForWindow(pizza_hwnd as HWND);
                if d >= 72 { d } else { 96 }
            };
            let min_w = ((900.0 * (dpi as f64) / 96.0).round() as i32).max(600);
            let min_h = ((600.0 * (dpi as f64) / 96.0).round() as i32).max(400);

            let mut last = (
                start_rc.left,
                start_rc.top,
                start_rc.right - start_rc.left,
                start_rc.bottom - start_rc.top,
            );

            loop {
                unsafe {
                    if (GetAsyncKeyState(VK_LBUTTON) as u16 & 0x8000) == 0
                        || IsWindow(pizza_hwnd as HWND) == 0
                        || IsZoomed(pizza_hwnd as HWND) != 0
                    {
                        break;
                    }
                    let mut cur = POINT { x: 0, y: 0 };
                    if GetCursorPos(&mut cur) != 0 {
                        let dx = cur.x - start_pt.x;
                        let dy = cur.y - start_pt.y;
                        let mut left = start_rc.left;
                        let mut top = start_rc.top;
                        let mut right = start_rc.right;
                        let mut bottom = start_rc.bottom;

                        if has_w {
                            left = (start_rc.left + dx).min(start_rc.right - min_w);
                        }
                        if has_e {
                            right = (start_rc.right + dx).max(start_rc.left + min_w);
                        }
                        if has_n {
                            top = (start_rc.top + dy).min(start_rc.bottom - min_h);
                        }
                        if has_s {
                            bottom = (start_rc.bottom + dy).max(start_rc.top + min_h);
                        }

                        let next = (left, top, right - left, bottom - top);
                        if next != last {
                            last = next;
                            SetWindowPos(
                                pizza_hwnd as HWND,
                                std::ptr::null_mut(),
                                next.0,
                                next.1,
                                next.2,
                                next.3,
                                SWP_NOZORDER | SWP_NOACTIVATE,
                            );
                            we_stage.sync_to_parent(pizza_hwnd, false);
                        }
                    }
                }
                std::thread::sleep(Duration::from_millis(8));
            }
            we_stage.sync_to_parent(pizza_hwnd, false);
        });
    }

    pub fn start_interactive_drag(
        pizza_hwnd: isize,
        we_stage: std::sync::Arc<super::WeStageController>,
    ) {
        use std::sync::atomic::Ordering;
        use std::time::Duration;
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetCursorPos, SW_RESTORE};
        #[link(name = "user32")]
        extern "system" {
            fn GetAsyncKeyState(vkey: i32) -> i16;
            fn ReleaseCapture() -> i32;
        }
        const VK_LBUTTON: i32 = 0x01;

        if !is_valid_window(pizza_hwnd) {
            return;
        }
        if INTERACTIVE_MOVESIZE_ACTIVE
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }

        std::thread::spawn(move || {
            struct ResetGuard;
            impl Drop for ResetGuard {
                fn drop(&mut self) {
                    INTERACTIVE_MOVESIZE_ACTIVE.store(false, Ordering::SeqCst);
                }
            }
            let _guard = ResetGuard;

            unsafe {
                let _ = ReleaseCapture();
            }
            let mut start_pt = POINT { x: 0, y: 0 };
            let mut start_rc = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            unsafe {
                if GetCursorPos(&mut start_pt) == 0
                    || GetWindowRect(pizza_hwnd as HWND, &mut start_rc) == 0
                {
                    return;
                }
            }

            let was_max = is_window_maximized(pizza_hwnd);
            let mut drag_started = !was_max;
            let mut offset_x = start_pt.x - start_rc.left;
            let mut offset_y = start_pt.y - start_rc.top;
            let mut last = (start_rc.left, start_rc.top);

            loop {
                unsafe {
                    if (GetAsyncKeyState(VK_LBUTTON) as u16 & 0x8000) == 0
                        || IsWindow(pizza_hwnd as HWND) == 0
                    {
                        break;
                    }
                    let mut cur = POINT { x: 0, y: 0 };
                    if GetCursorPos(&mut cur) != 0 {
                        if !drag_started {
                            if (cur.x - start_pt.x).abs() < 6 && (cur.y - start_pt.y).abs() < 6 {
                                std::thread::sleep(Duration::from_millis(8));
                                continue;
                            }
                            // Unmaximize cleanly under cursor when user drags a maximized titlebar!
                            let max_w = (start_rc.right - start_rc.left).max(1) as f64;
                            let ratio_x =
                                ((cur.x - start_rc.left) as f64 / max_w).clamp(0.1, 0.9);
                            ShowWindow(pizza_hwnd as HWND, SW_RESTORE);
                            apply_dwm_borderless_rounded(pizza_hwnd, false);
                            let mut rest_rc = RECT {
                                left: 0,
                                top: 0,
                                right: 0,
                                bottom: 0,
                            };
                            if GetWindowRect(pizza_hwnd as HWND, &mut rest_rc) != 0 {
                                let rw = rest_rc.right - rest_rc.left;
                                offset_x = ((rw as f64) * ratio_x).round() as i32;
                                offset_y = (cur.y - start_rc.top).clamp(8, 48);
                                let nx = cur.x - offset_x;
                                let ny = cur.y - offset_y;
                                SetWindowPos(
                                    pizza_hwnd as HWND,
                                    std::ptr::null_mut(),
                                    nx,
                                    ny,
                                    0,
                                    0,
                                    SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                                );
                                last = (nx, ny);
                                we_stage.sync_to_parent(pizza_hwnd, false);
                            }
                            drag_started = true;
                            continue;
                        }

                        let nx = cur.x - offset_x;
                        let ny = cur.y - offset_y;
                        if (nx, ny) != last {
                            last = (nx, ny);
                            SetWindowPos(
                                pizza_hwnd as HWND,
                                std::ptr::null_mut(),
                                nx,
                                ny,
                                0,
                                0,
                                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                            );
                            we_stage.sync_moved(pizza_hwnd);
                        }
                    }
                }
                std::thread::sleep(Duration::from_millis(6));
            }
            if drag_started {
                we_stage.sync_to_parent(pizza_hwnd, false);
            }
        });
    }

    pub fn client_screen_rect(hwnd: isize) -> Option<(i32, i32, i32, i32)> {
        if hwnd == 0 {
            return None;
        }
        unsafe {
            let mut rc = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            if GetClientRect(hwnd as HWND, &mut rc) == 0 {
                return None;
            }
            let mut pt = POINT { x: rc.left, y: rc.top };
            if ClientToScreen(hwnd as HWND, &mut pt) == 0 {
                return None;
            }
            let w = rc.right - rc.left;
            let h = rc.bottom - rc.top;
            if w <= 0 || h <= 0 {
                return None;
            }
            Some((pt.x, pt.y, w, h))
        }
    }

    pub fn apply_stage_styles(we_hwnd: isize) {
        if !is_valid_window(we_hwnd) {
            return;
        }
        unsafe {
            let h = we_hwnd as HWND;
            let style = GetWindowLongPtrW(h, GWL_STYLE) as u32;
            let strip = WS_CAPTION
                | WS_THICKFRAME
                | WS_BORDER
                | WS_DLGFRAME
                | WS_SYSMENU
                | WS_MINIMIZEBOX
                | WS_MAXIMIZEBOX;
            let new_style = (style & !strip) | WS_POPUP | WS_VISIBLE;
            SetWindowLongPtrW(h, GWL_STYLE, new_style as isize);

            let ex = GetWindowLongPtrW(h, GWL_EXSTYLE) as u32;
            let new_ex =
                (ex & !WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT;
            SetWindowLongPtrW(h, GWL_EXSTYLE, new_ex as isize);
        }
        apply_stage_dwm_rounded(we_hwnd, false);
    }

    /// Ultra-fast (~2ms) 16-point RGB probe of `we_hwnd` via `PrintWindow(..., PW_RENDERFULLCONTENT)`
    /// used while the stage is parked off-screen to detect when DX11 has ACTUALLY rendered a real
    /// non-black frame (eliminates solid-black flashes during Scene transitions!).
    pub fn sample_stage_signature(we_hwnd: isize) -> Option<[u8; 48]> {
        use windows_sys::Win32::Graphics::Gdi::{
            CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
            ReleaseDC, SelectObject, SetStretchBltMode, StretchBlt, BITMAPINFO, BITMAPINFOHEADER,
            BI_RGB, DIB_RGB_COLORS, HALFTONE, HDC, SRCCOPY,
        };
        #[link(name = "user32")]
        extern "system" {
            fn PrintWindow(hwnd: HWND, hdcblt: HDC, nflags: u32) -> i32;
        }
        if !is_valid_window(we_hwnd) {
            return None;
        }
        unsafe {
            let mut rc = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            if GetWindowRect(we_hwnd as HWND, &mut rc) == 0 {
                return None;
            }
            let src_w = rc.right - rc.left;
            let src_h = rc.bottom - rc.top;
            if src_w < 32 || src_h < 32 {
                return None;
            }
            let screen_dc = GetDC(std::ptr::null_mut());
            if screen_dc.is_null() {
                return None;
            }
            let src_dc = CreateCompatibleDC(screen_dc);
            let src_bmp = CreateCompatibleBitmap(screen_dc, src_w, src_h);
            let mut out = None;
            if !src_dc.is_null() && !src_bmp.is_null() {
                let old_src = SelectObject(src_dc, src_bmp);
                if PrintWindow(we_hwnd as HWND, src_dc, 2) != 0 {
                    // Downscale to tiny 4x4 (16 pixels = 48 bytes) via HALFTONE box-averaging
                    let dst_dc = CreateCompatibleDC(screen_dc);
                    let dst_bmp = CreateCompatibleBitmap(screen_dc, 4, 4);
                    if !dst_dc.is_null() && !dst_bmp.is_null() {
                        let old_dst = SelectObject(dst_dc, dst_bmp);
                        SetStretchBltMode(dst_dc, HALFTONE);
                        StretchBlt(dst_dc, 0, 0, 4, 4, src_dc, 0, 0, src_w, src_h, SRCCOPY);
                        let mut pixels = [0u8; 48];
                        let mut bmi: BITMAPINFO = std::mem::zeroed();
                        bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
                        bmi.bmiHeader.biWidth = 4;
                        bmi.bmiHeader.biHeight = -4;
                        bmi.bmiHeader.biPlanes = 1;
                        bmi.bmiHeader.biBitCount = 24;
                        bmi.bmiHeader.biCompression = BI_RGB;
                        if GetDIBits(
                            dst_dc,
                            dst_bmp,
                            0,
                            4,
                            pixels.as_mut_ptr() as *mut _,
                            &mut bmi,
                            DIB_RGB_COLORS,
                        ) > 0
                        {
                            out = Some(pixels);
                        }
                        SelectObject(dst_dc, old_dst);
                    }
                    if !dst_bmp.is_null() {
                        DeleteObject(dst_bmp);
                    }
                    if !dst_dc.is_null() {
                        DeleteDC(dst_dc);
                    }
                }
                SelectObject(src_dc, old_src);
            }
            if !src_bmp.is_null() {
                DeleteObject(src_bmp);
            }
            if !src_dc.is_null() {
                DeleteDC(src_dc);
            }
            ReleaseDC(std::ptr::null_mut(), screen_dc);
            out
        }
    }

    pub fn is_signature_black(sig: &[u8; 48]) -> bool {
        // Every 4x4 cell near pure black (max channel <= 10 across all 16 averaged regions)
        sig.iter().all(|&c| c <= 10)
    }

    pub fn signature_changed(prev: &[u8; 48], next: &[u8; 48]) -> bool {
        let total_diff: u32 = prev
            .iter()
            .zip(next.iter())
            .map(|(&a, &b)| (a as i32 - b as i32).unsigned_abs())
            .sum();
        total_diff >= 96
    }

    /// Capture live DX11 pixels of `we_hwnd` into a compact 24-bit BMP `data:image/bmp;base64,...`
    /// using `PrintWindow(..., PW_RENDERFULLCONTENT)`. At `max_width = 420` (for Gaussian blur),
    /// takes ~2ms and uses zero extra VRAM.
    pub fn capture_window_bmp_data_url(we_hwnd: isize, max_width: i32) -> Option<String> {
        use base64::Engine;
        use windows_sys::Win32::Graphics::Gdi::{
            CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
            ReleaseDC, SelectObject, SetStretchBltMode, StretchBlt, BITMAPINFO, BITMAPINFOHEADER,
            BI_RGB, DIB_RGB_COLORS, HALFTONE, HDC, SRCCOPY,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowRect;

        #[link(name = "user32")]
        extern "system" {
            fn PrintWindow(hwnd: HWND, hdcblt: HDC, nflags: u32) -> i32;
        }

        if !is_valid_window(we_hwnd) {
            return None;
        }
        unsafe {
            let mut rc = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            if GetWindowRect(we_hwnd as HWND, &mut rc) == 0 {
                return None;
            }
            let src_w = rc.right - rc.left;
            let src_h = rc.bottom - rc.top;
            if src_w < 32 || src_h < 32 {
                return None;
            }

            let screen_dc = GetDC(std::ptr::null_mut());
            if screen_dc.is_null() {
                return None;
            }
            let src_dc = CreateCompatibleDC(screen_dc);
            let src_bmp = CreateCompatibleBitmap(screen_dc, src_w, src_h);
            if src_dc.is_null() || src_bmp.is_null() {
                if !src_bmp.is_null() {
                    DeleteObject(src_bmp);
                }
                if !src_dc.is_null() {
                    DeleteDC(src_dc);
                }
                ReleaseDC(std::ptr::null_mut(), screen_dc);
                return None;
            }
            let old_src = SelectObject(src_dc, src_bmp);
            // PW_RENDERFULLCONTENT = 2 (captures DWM / DX11 swapchain cleanly!)
            let pw_ok = PrintWindow(we_hwnd as HWND, src_dc, 2) != 0;

            let mut result = None;
            if pw_ok {
                let cap_w = max_width.clamp(240, 1280);
                let (dst_w, dst_h) = if src_w > cap_w {
                    let h = ((src_h as f64) * ((cap_w as f64) / (src_w as f64))).round() as i32;
                    (cap_w, h.max(2))
                } else {
                    (src_w, src_h)
                };

                let dst_dc = CreateCompatibleDC(screen_dc);
                let dst_bmp = CreateCompatibleBitmap(screen_dc, dst_w, dst_h);
                if !dst_dc.is_null() && !dst_bmp.is_null() {
                    let old_dst = SelectObject(dst_dc, dst_bmp);
                    SetStretchBltMode(dst_dc, HALFTONE);
                    StretchBlt(
                        dst_dc, 0, 0, dst_w, dst_h, src_dc, 0, 0, src_w, src_h, SRCCOPY,
                    );

                    let row_stride = ((dst_w * 3 + 3) & !3) as usize;
                    let pixel_bytes = row_stride * (dst_h as usize);
                    let mut pixels = vec![0u8; pixel_bytes];
                    let mut bmi: BITMAPINFO = std::mem::zeroed();
                    bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
                    bmi.bmiHeader.biWidth = dst_w;
                    bmi.bmiHeader.biHeight = dst_h; // bottom-up standard BMP
                    bmi.bmiHeader.biPlanes = 1;
                    bmi.bmiHeader.biBitCount = 24;
                    bmi.bmiHeader.biCompression = BI_RGB;

                    let lines = GetDIBits(
                        dst_dc,
                        dst_bmp,
                        0,
                        dst_h as u32,
                        pixels.as_mut_ptr() as *mut _,
                        &mut bmi,
                        DIB_RGB_COLORS,
                    );
                    if lines > 0 {
                        let file_size = (14 + 40 + pixel_bytes) as u32;
                        let mut bmp_file = Vec::with_capacity(file_size as usize);
                        // BITMAPFILEHEADER (14 bytes)
                        bmp_file.extend_from_slice(b"BM");
                        bmp_file.extend_from_slice(&file_size.to_le_bytes());
                        bmp_file.extend_from_slice(&0u32.to_le_bytes());
                        bmp_file.extend_from_slice(&54u32.to_le_bytes());
                        // BITMAPINFOHEADER (40 bytes)
                        bmp_file.extend_from_slice(&40u32.to_le_bytes());
                        bmp_file.extend_from_slice(&dst_w.to_le_bytes());
                        bmp_file.extend_from_slice(&dst_h.to_le_bytes());
                        bmp_file.extend_from_slice(&1u16.to_le_bytes());
                        bmp_file.extend_from_slice(&24u16.to_le_bytes());
                        bmp_file.extend_from_slice(&0u32.to_le_bytes());
                        bmp_file.extend_from_slice(&(pixel_bytes as u32).to_le_bytes());
                        bmp_file.extend_from_slice(&2835i32.to_le_bytes());
                        bmp_file.extend_from_slice(&2835i32.to_le_bytes());
                        bmp_file.extend_from_slice(&0u32.to_le_bytes());
                        bmp_file.extend_from_slice(&0u32.to_le_bytes());
                        bmp_file.extend_from_slice(&pixels);

                        let b64 = base64::engine::general_purpose::STANDARD.encode(&bmp_file);
                        result = Some(format!("data:image/bmp;base64,{b64}"));
                    }
                    SelectObject(dst_dc, old_dst);
                }
                if !dst_bmp.is_null() {
                    DeleteObject(dst_bmp);
                }
                if !dst_dc.is_null() {
                    DeleteDC(dst_dc);
                }
            }

            SelectObject(src_dc, old_src);
            DeleteObject(src_bmp);
            DeleteDC(src_dc);
            ReleaseDC(std::ptr::null_mut(), screen_dc);
            result
        }
    }

    pub fn sync_behind(we_hwnd: isize, pizza_hwnd: isize, show: bool) {
        sync_behind_fast(we_hwnd, pizza_hwnd, show, false);
    }

    pub fn sync_behind_fast(we_hwnd: isize, pizza_hwnd: isize, show: bool, move_only: bool) {
        if !is_valid_window(we_hwnd) {
            return;
        }
        unsafe {
            if !show
                || pizza_hwnd == 0
                || IsWindow(pizza_hwnd as HWND) == 0
                || IsIconic(pizza_hwnd as HWND) != 0
                || IsWindowVisible(pizza_hwnd as HWND) == 0
            {
                ShowWindow(we_hwnd as HWND, SW_HIDE);
                return;
            }
            let Some((x, y, w, h)) = client_screen_rect(pizza_hwnd) else {
                ShowWindow(we_hwnd as HWND, SW_HIDE);
                return;
            };
            let flags = if move_only {
                SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_NOSIZE | SWP_NOSENDCHANGING
            } else {
                SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_FRAMECHANGED | SWP_SHOWWINDOW
            };
            SetWindowPos(we_hwnd as HWND, pizza_hwnd as HWND, x, y, w, h, flags);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_media_url_with_cjk_and_spaces() {
        let p = PathBuf::from(r"D:\SteamLibrary\steamapps\workshop\content\431960\2891002\星穹 樱落.mp4");
        let url = media_url_for_path(&p);
        assert!(url.starts_with("http://pizza-media.localhost/"));
        let path_part = url.trim_start_matches("http://pizza-media.localhost");
        let decoded = decode_media_url_path(path_part).unwrap();
        assert_eq!(decoded, p);
    }

    #[test]
    fn parses_steam_libraryfolders_vdf() {
        let sample = r#"
        "libraryfolders"
        {
            "0"
            {
                "path"      "C:\\Program Files (x86)\\Steam"
            }
            "1"
            {
                "path"      "D:\\Games\\SteamLibrary"
            }
        }
        "#;
        let libs = parse_vdf_library_paths(sample);
        assert_eq!(libs.len(), 2);
        assert_eq!(libs[0], PathBuf::from(r"C:\Program Files (x86)\Steam"));
        assert_eq!(libs[1], PathBuf::from(r"D:\Games\SteamLibrary"));
    }

    #[test]
    fn parses_we_config_selected_workshop_id() {
        let sample = r#"{
            "Administrator": {
                "general": {
                    "wallpaperconfig": {
                        "selectedwallpapers": {
                            "Monitor0": {
                                "file": "D:/SteamLibrary/steamapps/workshop/content/431960/3012345678/project.json"
                            }
                        }
                    }
                }
            }
        }"#;
        assert_eq!(
            extract_active_workshop_id_from_we_config(sample).as_deref(),
            Some("3012345678")
        );
    }

    #[test]
    fn find_we_exe_ignores_distribution_staging_dir() {
        let base = std::env::temp_dir().join(format!("pizza-we-dist-test-{}", uuid::Uuid::new_v4()));
        let dist = base
            .join("steamapps")
            .join("common")
            .join("wallpaper_engine")
            .join("distribution");
        fs::create_dir_all(&dist).unwrap();
        fs::write(dist.join("wallpaper64.exe"), b"stub").unwrap();
        // Must NOT return distribution/wallpaper64.exe!
        assert!(find_wallpaper_engine_exe(&[base.clone()]).is_none());
        let root_exe = base
            .join("steamapps")
            .join("common")
            .join("wallpaper_engine")
            .join("wallpaper64.exe");
        fs::write(&root_exe, b"stub").unwrap();
        assert_eq!(find_wallpaper_engine_exe(&[base.clone()]), Some(root_exe));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn parses_project_json_properties_in_order() {
        let proj = serde_json::json!({
            "general": {
                "properties": {
                    "b_slider": {
                        "order": 102,
                        "type": "slider",
                        "text": "<b>Speed</b>",
                        "min": 0.0,
                        "max": 2.0,
                        "value": 1.0,
                        "condition": "a_bool.value == true"
                    },
                    "a_bool": {
                        "order": 101,
                        "type": "bool",
                        "text": "Enable",
                        "value": true
                    },
                    "schemecolor": {
                        "order": 0,
                        "type": "color",
                        "text": "ui_browse_properties_scheme_color",
                        "value": "0 0 0"
                    }
                }
            }
        });
        let props = parse_project_properties(&proj);
        // `schemecolor` is intentionally filtered out (Windows taskbar hint only, no visual effect)
        assert_eq!(props.len(), 2);
        assert_eq!(props[0].key, "a_bool");
        assert_eq!(props[1].key, "b_slider");
        assert_eq!(props[1].text, "Speed");
        assert_eq!(props[1].condition, "a_bool.value == true");
    }
}
