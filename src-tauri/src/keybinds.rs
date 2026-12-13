use crate::content;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeybindConfig {
    /// Sync launcher overrides into each instance's `options.txt` before launching.
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// Pull in-game keybind edits back into global config after Minecraft exits.
    #[serde(default = "default_true")]
    pub sync_from_game: bool,
    /// Deprecated: kept for backwards deserialization only; conflict unbinding is now user-selected.
    #[serde(default)]
    pub auto_unbind_conflicts: bool,
    #[serde(default)]
    pub overrides: BTreeMap<String, KeybindOverride>,
    #[serde(default)]
    pub issues: Vec<KeybindIssue>,
    #[serde(default)]
    pub ignored_per_instance: BTreeMap<String, Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_sync: Option<KeybindSyncSummary>,
}

impl Default for KeybindConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            sync_from_game: true,
            auto_unbind_conflicts: false,
            overrides: BTreeMap::new(),
            issues: Vec::new(),
            ignored_per_instance: BTreeMap::new(),
            last_sync: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeybindOverride {
    /// Canonical LWJGL 3 value, e.g. "key.keyboard.r", "key.mouse.4",
    /// "key.keyboard.r:CONTROL", or "key.keyboard.unknown".
    pub value: String,
    /// Original scanned default value (for Mod keys so "还原默认" restores cleanly).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub default_value: String,
    /// True when explicitly edited by user (or pulled from in-game edit); false for untouched auto-imported Mod keys.
    #[serde(default = "default_true")]
    pub modified: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub label: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub en_label: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub source: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub en_source: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub mod_id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub is_mod: bool,
    /// When explicitly unbound by user via "仅留此项" conflict resolution.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cleared_by: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeybindIssue {
    pub id: String,
    pub key_id: String,
    pub label: String,
    pub bound_value: String,
    pub instance_id: String,
    pub instance_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub candidate_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub similarity: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub candidate_value: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct KeybindSyncSummary {
    pub synced_at: String,
    pub instances: usize,
    pub applied: usize,
    pub unbound_conflicts: usize,
    pub issues_found: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedModKey {
    pub key_id: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub en_label: String,
    pub source: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub en_source: String,
    #[serde(default)]
    pub mod_id: String,
    pub value: String,
    pub instance_id: String,
    pub instance_name: String,
}

#[derive(Debug, Clone, Copy)]
pub struct VanillaKeyDef {
    pub key_id: &'static str,
    pub label: &'static str,
    pub default_value: &'static str,
}

pub const VANILLA_KEYS: &[VanillaKeyDef] = &[
    // Movement
    VanillaKeyDef { key_id: "key_key.forward", label: "前进", default_value: "key.keyboard.w" },
    VanillaKeyDef { key_id: "key_key.back", label: "后退", default_value: "key.keyboard.s" },
    VanillaKeyDef { key_id: "key_key.left", label: "向左移动", default_value: "key.keyboard.a" },
    VanillaKeyDef { key_id: "key_key.right", label: "向右移动", default_value: "key.keyboard.d" },
    VanillaKeyDef { key_id: "key_key.jump", label: "跳跃", default_value: "key.keyboard.space" },
    VanillaKeyDef { key_id: "key_key.sneak", label: "潜行", default_value: "key.keyboard.left.shift" },
    VanillaKeyDef { key_id: "key_key.sprint", label: "疾跑", default_value: "key.keyboard.left.control" },
    // Gameplay
    VanillaKeyDef { key_id: "key_key.attack", label: "攻击 / 破坏", default_value: "key.mouse.left" },
    VanillaKeyDef { key_id: "key_key.use", label: "使用物品 / 放置方块", default_value: "key.mouse.right" },
    VanillaKeyDef { key_id: "key_key.pickItem", label: "选取方块", default_value: "key.mouse.middle" },
    // Inventory
    VanillaKeyDef { key_id: "key_key.inventory", label: "打开 / 关闭物品栏", default_value: "key.keyboard.e" },
    VanillaKeyDef { key_id: "key_key.swapOffhand", label: "与副手交换物品", default_value: "key.keyboard.f" },
    VanillaKeyDef { key_id: "key_key.drop", label: "丢弃选中物品", default_value: "key.keyboard.q" },
    VanillaKeyDef { key_id: "key_key.hotbar.1", label: "快捷栏 1", default_value: "key.keyboard.1" },
    VanillaKeyDef { key_id: "key_key.hotbar.2", label: "快捷栏 2", default_value: "key.keyboard.2" },
    VanillaKeyDef { key_id: "key_key.hotbar.3", label: "快捷栏 3", default_value: "key.keyboard.3" },
    VanillaKeyDef { key_id: "key_key.hotbar.4", label: "快捷栏 4", default_value: "key.keyboard.4" },
    VanillaKeyDef { key_id: "key_key.hotbar.5", label: "快捷栏 5", default_value: "key.keyboard.5" },
    VanillaKeyDef { key_id: "key_key.hotbar.6", label: "快捷栏 6", default_value: "key.keyboard.6" },
    VanillaKeyDef { key_id: "key_key.hotbar.7", label: "快捷栏 7", default_value: "key.keyboard.7" },
    VanillaKeyDef { key_id: "key_key.hotbar.8", label: "快捷栏 8", default_value: "key.keyboard.8" },
    VanillaKeyDef { key_id: "key_key.hotbar.9", label: "快捷栏 9", default_value: "key.keyboard.9" },
    // Camera & Misc
    VanillaKeyDef { key_id: "key_key.togglePerspective", label: "切换视角", default_value: "key.keyboard.f5" },
    VanillaKeyDef { key_id: "key_key.smoothCamera", label: "切换电影视角", default_value: "key.keyboard.unknown" },
    VanillaKeyDef { key_id: "key_key.screenshot", label: "截屏", default_value: "key.keyboard.f2" },
    VanillaKeyDef { key_id: "key_key.fullscreen", label: "切换全屏", default_value: "key.keyboard.f11" },
    VanillaKeyDef { key_id: "key_key.spectatorOutlines", label: "高亮玩家（旁观）", default_value: "key.keyboard.unknown" },
    // UI & Creative
    VanillaKeyDef { key_id: "key_key.advancements", label: "进度", default_value: "key.keyboard.l" },
    VanillaKeyDef { key_id: "key_key.loadToolbarActivator", label: "读取快捷栏", default_value: "key.keyboard.x" },
    VanillaKeyDef { key_id: "key_key.saveToolbarActivator", label: "保存快捷栏", default_value: "key.keyboard.c" },
    // Multiplayer
    VanillaKeyDef { key_id: "key_key.chat", label: "打开聊天栏", default_value: "key.keyboard.t" },
    VanillaKeyDef { key_id: "key_key.command", label: "输入命令", default_value: "key.keyboard.slash" },
    VanillaKeyDef { key_id: "key_key.playerlist", label: "列出玩家", default_value: "key.keyboard.tab" },
    VanillaKeyDef { key_id: "key_key.socialInteractions", label: "社交界面", default_value: "key.keyboard.p" },
];

pub fn find_vanilla(key_id: &str) -> Option<&'static VanillaKeyDef> {
    VANILLA_KEYS.iter().find(|k| k.key_id == key_id)
}

pub fn is_vanilla_key(key_id: &str) -> bool {
    find_vanilla(key_id).is_some()
}

/// Detect whether a Minecraft version string uses legacy LWJGL 2 numeric keycodes (<= 1.12.2).
pub fn uses_lwjgl2(mc_version: &str) -> bool {
    let trimmed = mc_version.trim();
    let mut parts = trimmed.split('.');
    let Some(major_str) = parts.next() else {
        return false;
    };
    let Ok(major) = major_str.parse::<u32>() else {
        return false;
    };
    if major >= 2 {
        // 26.x+ new Mojang year-based versioning uses LWJGL 3
        return false;
    }
    if major == 1 {
        let minor_raw = parts.next().unwrap_or("");
        let minor_digits: String = minor_raw.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(minor) = minor_digits.parse::<u32>() {
            return minor <= 12;
        }
    }
    false
}

/// Bidirectional LWJGL 3 <-> LWJGL 2 mapping table (base key without modifier).
const LWJGL_MAP: &[(&str, i32)] = &[
    ("key.keyboard.unknown", 0),
    ("key.keyboard.escape", 1),
    ("key.keyboard.1", 2),
    ("key.keyboard.2", 3),
    ("key.keyboard.3", 4),
    ("key.keyboard.4", 5),
    ("key.keyboard.5", 6),
    ("key.keyboard.6", 7),
    ("key.keyboard.7", 8),
    ("key.keyboard.8", 9),
    ("key.keyboard.9", 10),
    ("key.keyboard.0", 11),
    ("key.keyboard.minus", 12),
    ("key.keyboard.equal", 13),
    ("key.keyboard.backspace", 14),
    ("key.keyboard.tab", 15),
    ("key.keyboard.q", 16),
    ("key.keyboard.w", 17),
    ("key.keyboard.e", 18),
    ("key.keyboard.r", 19),
    ("key.keyboard.t", 20),
    ("key.keyboard.y", 21),
    ("key.keyboard.u", 22),
    ("key.keyboard.i", 23),
    ("key.keyboard.o", 24),
    ("key.keyboard.p", 25),
    ("key.keyboard.left.bracket", 26),
    ("key.keyboard.right.bracket", 27),
    ("key.keyboard.enter", 28),
    ("key.keyboard.left.control", 29),
    ("key.keyboard.a", 30),
    ("key.keyboard.s", 31),
    ("key.keyboard.d", 32),
    ("key.keyboard.f", 33),
    ("key.keyboard.g", 34),
    ("key.keyboard.h", 35),
    ("key.keyboard.j", 36),
    ("key.keyboard.k", 37),
    ("key.keyboard.l", 38),
    ("key.keyboard.semicolon", 39),
    ("key.keyboard.apostrophe", 40),
    ("key.keyboard.grave.accent", 41),
    ("key.keyboard.left.shift", 42),
    ("key.keyboard.backslash", 43),
    ("key.keyboard.z", 44),
    ("key.keyboard.x", 45),
    ("key.keyboard.c", 46),
    ("key.keyboard.v", 47),
    ("key.keyboard.b", 48),
    ("key.keyboard.n", 49),
    ("key.keyboard.m", 50),
    ("key.keyboard.comma", 51),
    ("key.keyboard.period", 52),
    ("key.keyboard.slash", 53),
    ("key.keyboard.right.shift", 54),
    ("key.keyboard.keypad.multiply", 55),
    ("key.keyboard.left.alt", 56),
    ("key.keyboard.space", 57),
    ("key.keyboard.caps.lock", 58),
    ("key.keyboard.f1", 59),
    ("key.keyboard.f2", 60),
    ("key.keyboard.f3", 61),
    ("key.keyboard.f4", 62),
    ("key.keyboard.f5", 63),
    ("key.keyboard.f6", 64),
    ("key.keyboard.f7", 65),
    ("key.keyboard.f8", 66),
    ("key.keyboard.f9", 67),
    ("key.keyboard.f10", 68),
    ("key.keyboard.num.lock", 69),
    ("key.keyboard.scroll.lock", 70),
    ("key.keyboard.keypad.7", 71),
    ("key.keyboard.keypad.8", 72),
    ("key.keyboard.keypad.9", 73),
    ("key.keyboard.keypad.subtract", 74),
    ("key.keyboard.keypad.4", 75),
    ("key.keyboard.keypad.5", 76),
    ("key.keyboard.keypad.6", 77),
    ("key.keyboard.keypad.add", 78),
    ("key.keyboard.keypad.1", 79),
    ("key.keyboard.keypad.2", 80),
    ("key.keyboard.keypad.3", 81),
    ("key.keyboard.keypad.0", 82),
    ("key.keyboard.keypad.decimal", 83),
    ("key.keyboard.f11", 87),
    ("key.keyboard.f12", 88),
    ("key.keyboard.keypad.enter", 156),
    ("key.keyboard.right.control", 157),
    ("key.keyboard.keypad.divide", 181),
    ("key.keyboard.right.alt", 184),
    ("key.keyboard.pause", 197),
    ("key.keyboard.home", 199),
    ("key.keyboard.up", 200),
    ("key.keyboard.page.up", 201),
    ("key.keyboard.left", 203),
    ("key.keyboard.right", 205),
    ("key.keyboard.end", 207),
    ("key.keyboard.down", 208),
    ("key.keyboard.page.down", 209),
    ("key.keyboard.insert", 210),
    ("key.keyboard.delete", 211),
    ("key.mouse.left", -100),
    ("key.mouse.right", -99),
    ("key.mouse.middle", -98),
    ("key.mouse.4", -97),
    ("key.mouse.5", -96),
    ("key.mouse.6", -95),
    ("key.mouse.7", -94),
    ("key.mouse.8", -93),
];

/// Split a canonical keybind into (base_key, optional_modifier), e.g. ("key.keyboard.r", Some("CONTROL")).
pub fn split_key_modifier(raw: &str) -> (String, Option<String>) {
    let trimmed = raw.trim();
    if let Some((base, modi)) = trimmed.split_once(':') {
        let m = modi.trim().to_ascii_uppercase();
        if matches!(m.as_str(), "CONTROL" | "SHIFT" | "ALT") {
            return (base.trim().to_string(), Some(m));
        }
    }
    (trimmed.to_string(), None)
}

/// Normalize an `options.txt` raw binding value (LWJGL 3 string or LWJGL 2 integer) to canonical LWJGL 3.
pub fn normalize_options_value(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "key.keyboard.unknown".into();
    }
    let (base, modi) = split_key_modifier(trimmed);
    let canonical_base = if let Ok(num) = base.parse::<i32>() {
        LWJGL_MAP
            .iter()
            .find(|(_, code)| *code == num)
            .map(|(k, _)| (*k).to_string())
            .unwrap_or_else(|| "key.keyboard.unknown".into())
    } else {
        base
    };
    if canonical_base == "key.keyboard.unknown" {
        return canonical_base;
    }
    match modi {
        Some(m) => format!("{canonical_base}:{m}"),
        None => canonical_base,
    }
}

/// Convert canonical LWJGL 3 value into target `options.txt` string (LWJGL 3 or LWJGL 2 numeric).
pub fn format_for_options(canonical: &str, legacy_lwjgl2: bool) -> String {
    let norm = normalize_options_value(canonical);
    if !legacy_lwjgl2 {
        return norm;
    }
    let (base, _modi) = split_key_modifier(&norm);
    let code = LWJGL_MAP
        .iter()
        .find(|(k, _)| *k == base)
        .map(|(_, c)| *c)
        .unwrap_or(0);
    code.to_string()
}

pub fn is_unbound_value(canonical: &str) -> bool {
    let norm = normalize_options_value(canonical);
    norm == "key.keyboard.unknown" || norm == "0"
}

fn tokenize_key_name(key_id: &str) -> HashSet<String> {
    let stripped = key_id
        .strip_prefix("key_")
        .unwrap_or(key_id)
        .strip_prefix("key.")
        .unwrap_or(key_id);
    let mut out = HashSet::new();
    let mut buf = String::new();
    for ch in stripped.chars() {
        if ch.is_ascii_alphanumeric() {
            if ch.is_ascii_uppercase() && !buf.is_empty() {
                out.insert(buf.to_ascii_lowercase());
                buf.clear();
            }
            buf.push(ch);
        } else if !buf.is_empty() {
            out.insert(buf.to_ascii_lowercase());
            buf.clear();
        }
    }
    if !buf.is_empty() {
        out.insert(buf.to_ascii_lowercase());
    }
    out.remove("key");
    out.remove("keys");
    out.remove("bind");
    out.remove("keybind");
    out
}

fn key_similarity(a: &str, b: &str) -> u8 {
    let ta = tokenize_key_name(a);
    let tb = tokenize_key_name(b);
    if ta.is_empty() || tb.is_empty() {
        return 0;
    }
    let inter = ta.intersection(&tb).count();
    if inter == 0 {
        return 0;
    }
    let union = ta.union(&tb).count();
    let score = (inter as f64 / union as f64) * 100.0;
    score.round().clamp(0.0, 99.0) as u8
}

fn strip_mc_fmt(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '§' {
            let _ = chars.next();
            continue;
        }
        out.push(c);
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn extract_filename_cn_prefix(file_name: &str) -> Option<String> {
    let stem = file_name
        .strip_suffix(".disabled")
        .or_else(|| file_name.strip_suffix(".DISABLED"))
        .unwrap_or(file_name);
    let stem = stem
        .strip_suffix(".jar")
        .or_else(|| stem.strip_suffix(".JAR"))
        .unwrap_or(stem);
    if !content::has_cjk_text(stem) {
        return None;
    }
    // 1. Leading [中文名] / 【中文名】 prefix (possibly after [1.21.1] tag)
    let mut rest = stem.trim();
    let mut bracket_cn: Option<String> = None;
    while rest.starts_with('[') || rest.starts_with('【') {
        let open_len = rest.chars().next().map(|c| c.len_utf8()).unwrap_or(1);
        let after_open = &rest[open_len..];
        let close_pos = after_open.find(|c| c == ']' || c == '】');
        let Some(pos) = close_pos else { break };
        let inner = after_open[..pos].trim();
        if content::has_cjk_text(inner) {
            bracket_cn = Some(inner.to_string());
        }
        let close_len = after_open[pos..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
        rest = after_open[pos + close_len..].trim_start();
    }
    if bracket_cn.is_some() {
        return bracket_cn;
    }
    // 2. Dash-separated Chinese prefix before English slug, e.g. "机械动力：超级管道-create_hypertube-0.6.0"
    if let Some((left, right)) = stem.split_once('-') {
        let l = left.trim();
        let r = right.trim();
        if !l.is_empty()
            && content::has_cjk_text(l)
            && r.chars().next().map(|c| c.is_ascii_alphabetic()).unwrap_or(false)
        {
            return Some(l.to_string());
        }
    }
    None
}

fn humanize_identifier(raw: &str) -> String {
    let mut words: Vec<String> = Vec::new();
    for seg in raw.split(['.', '_', '-']).filter(|s| !s.is_empty()) {
        let lower = seg.to_ascii_lowercase();
        if matches!(lower.as_str(), "key" | "keys" | "keybind" | "keybinds" | "desc" | "description" | "gui") {
            continue;
        }
        // Split camelCase
        let mut buf = String::new();
        for ch in seg.chars() {
            if ch.is_ascii_uppercase() && !buf.is_empty() {
                words.push(buf.clone());
                buf.clear();
            }
            buf.push(ch);
        }
        if !buf.is_empty() {
            words.push(buf);
        }
    }
    if words.is_empty() {
        return raw.to_string();
    }
    words
        .into_iter()
        .map(|w| {
            let mut cs = w.chars();
            match cs.next() {
                Some(first) => format!("{}{}", first.to_ascii_uppercase(), cs.as_str()),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn guess_mod_namespace_from_key(key_id: &str) -> String {
    let raw = key_id.strip_prefix("key_").unwrap_or(key_id);
    let parts: Vec<&str> = raw.split('.').filter(|s| !s.is_empty()).collect();
    if parts.is_empty() {
        return "other".into();
    }
    let first = parts[0].to_ascii_lowercase();
    if matches!(first.as_str(), "key" | "keys" | "keybind" | "keybinds" | "gui" | "category") && parts.len() > 1 {
        let second = parts[1].to_ascii_lowercase();
        if let Some((prefix, _)) = second.split_once('_') {
            if parts.len() == 2 && prefix.len() >= 3 {
                return prefix.to_string();
            }
        }
        return second;
    }
    first
}

/// Derive a clean fallback human label and source tag from a Mod `key_*` identifier in `options.txt`.
pub fn infer_mod_key_meta(key_id: &str) -> (String, String) {
    let ns = guess_mod_namespace_from_key(key_id);
    let source = content::lookup_local_mod_cn_title(&ns, &ns).unwrap_or_else(|| {
        match ns.as_str() {
            "jei" => "JEI 物品管理器".to_string(),
            "rei" => "REI 物品管理器".to_string(),
            "emi" => "EMI 物品管理器".to_string(),
            "xaero" | "xaerominimap" | "xaeroworldmap" => "Xaero 小地图".to_string(),
            "create" => "机械动力".to_string(),
            "jade" => "Jade 玉".to_string(),
            "tacz" => "TaCZ 永恒枪械工坊".to_string(),
            "iris" | "oculus" => "Iris 光影".to_string(),
            "sodium" | "embeddium" => "钠".to_string(),
            "quark" => "夸克".to_string(),
            "supplementaries" => "锦致装饰".to_string(),
            "curios" => "饰品栏".to_string(),
            "paraglider" => "滑翔伞".to_string(),
            "modernfix" => "ModernFix".to_string(),
            "freecam" => "灵魂出窍".to_string(),
            "litematica" => "投影".to_string(),
            "tweakeroo" => "Tweakeroo".to_string(),
            "minihud" => "MiniHUD".to_string(),
            "journeymap" => "旅行地图".to_string(),
            "inventoryprofiles" | "inventoryprofilesnext" | "ipn" => "一键背包整理".to_string(),
            other => humanize_identifier(other),
        }
    });
    let raw = key_id.strip_prefix("key_").unwrap_or(key_id);
    let stripped = raw
        .strip_prefix("key.")
        .or_else(|| raw.strip_prefix("gui."))
        .unwrap_or(raw);
    let without_ns = stripped
        .strip_prefix(&format!("{ns}."))
        .or_else(|| stripped.strip_prefix(&format!("{ns}_")))
        .unwrap_or(stripped);
    let label = humanize_identifier(without_ns);
    (label, source)
}

#[derive(Default)]
struct InstanceLangIndex {
    /// Translation key (without `key_` prefix) -> best localized text
    zh_cn: HashMap<String, String>,
    zh_tw: HashMap<String, String>,
    en_us: HashMap<String, String>,
    /// Translation key -> asset namespace `<ns>` inside the Mod JAR that defined it
    key_owner_ns: HashMap<String, String>,
    /// Asset namespace or modId (lowercase) -> preferred Chinese display name of that Mod
    mod_cn_names: HashMap<String, String>,
    /// Asset namespace or modId (lowercase) -> original English display name of that Mod
    mod_en_names: HashMap<String, String>,
    /// Category translation keys (`key.categories.<ns>` / `category.<ns>` -> zh_cn / en_us text)
    category_cn: HashMap<String, String>,
    category_en: HashMap<String, String>,
}

fn parse_lang_json_into(
    raw: &str,
    needed: &HashSet<String>,
    ns: &str,
    dest: &mut HashMap<String, String>,
    owner_map: Option<&mut HashMap<String, String>>,
    category_map: Option<&mut HashMap<String, String>>,
    overwrite: bool,
) {
    let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(raw) else {
        return;
    };
    let mut owner_opt = owner_map;
    let mut cat_opt = category_map;
    for (k, v) in map {
        let Some(val) = v.as_str() else { continue };
        let clean = strip_mc_fmt(val);
        if clean.is_empty() {
            continue;
        }
        if needed.contains(&k) {
            if overwrite || !dest.contains_key(&k) {
                dest.insert(k.clone(), clean.clone());
            }
            if let Some(owners) = owner_opt.as_deref_mut() {
                if ns != "minecraft" && !ns.is_empty() && !owners.contains_key(&k) {
                    owners.insert(k.clone(), ns.to_string());
                }
            }
        }
        if let Some(cats) = cat_opt.as_deref_mut() {
            let kl = k.to_ascii_lowercase();
            if kl.starts_with("key.categories.")
                || kl.starts_with("key.category.")
                || kl.starts_with("keys.category.")
                || kl.starts_with("category.")
            {
                if overwrite || !cats.contains_key(&kl) {
                    cats.insert(kl, clean);
                }
            }
        }
    }
}

fn parse_legacy_lang_into(
    raw: &str,
    needed: &HashSet<String>,
    ns: &str,
    dest: &mut HashMap<String, String>,
    owner_map: Option<&mut HashMap<String, String>>,
    category_map: Option<&mut HashMap<String, String>>,
    overwrite: bool,
) {
    let mut owner_opt = owner_map;
    let mut cat_opt = category_map;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let Some((k, v)) = trimmed.split_once('=') else {
            continue;
        };
        let k = k.trim();
        let clean = strip_mc_fmt(v.trim());
        if clean.is_empty() {
            continue;
        }
        if needed.contains(k) {
            if overwrite || !dest.contains_key(k) {
                dest.insert(k.to_string(), clean.clone());
            }
            if let Some(owners) = owner_opt.as_deref_mut() {
                if ns != "minecraft" && !ns.is_empty() && !owners.contains_key(k) {
                    owners.insert(k.to_string(), ns.to_string());
                }
            }
        }
        if let Some(cats) = cat_opt.as_deref_mut() {
            let kl = k.to_ascii_lowercase();
            if kl.starts_with("key.categories.")
                || kl.starts_with("key.category.")
                || kl.starts_with("keys.category.")
                || kl.starts_with("category.")
            {
                if overwrite || !cats.contains_key(&kl) {
                    cats.insert(kl, clean);
                }
            }
        }
    }
}

fn scan_zip_lang_entries(
    archive: &mut zip::ZipArchive<File>,
    needed: &HashSet<String>,
    idx: &mut InstanceLangIndex,
    is_resourcepack: bool,
    jar_mod_display: Option<&str>,
    jar_mod_en: Option<&str>,
) {
    // Collect matching entry indices first to avoid borrow conflicts
    let mut targets: Vec<(usize, String, u8, bool)> = Vec::new(); // (zip_idx, ns, tier: 0=zh_cn 1=zh_tw 2=en_us, is_json)
    let mut jar_namespaces: HashSet<String> = HashSet::new();

    for i in 0..archive.len() {
        let Ok(entry) = archive.by_index_raw(i) else {
            continue;
        };
        let name = entry.name();
        if !name.starts_with("assets/") {
            continue;
        }
        let rest = &name["assets/".len()..];
        let Some((ns, after_ns)) = rest.split_once('/') else {
            continue;
        };
        if ns.is_empty() {
            continue;
        }
        let lower_after = after_ns.to_ascii_lowercase();
        let Some(fname) = lower_after.strip_prefix("lang/") else {
            continue;
        };
        if fname.contains('/') {
            continue;
        }
        let (tier, is_json) = match fname {
            "zh_cn.json" => (0u8, true),
            "zh_cn.lang" => (0u8, false),
            "zh_tw.json" | "zh_hk.json" => (1u8, true),
            "zh_tw.lang" | "zh_hk.lang" => (1u8, false),
            "en_us.json" => (2u8, true),
            "en_us.lang" => (2u8, false),
            _ => continue,
        };
        if !is_resourcepack && ns != "minecraft" {
            jar_namespaces.insert(ns.to_ascii_lowercase());
        }
        targets.push((i, ns.to_ascii_lowercase(), tier, is_json));
    }

    for ns in &jar_namespaces {
        if let Some(mod_name) = jar_mod_display {
            let prefer = content::has_cjk_text(mod_name);
            let should_insert = idx
                .mod_cn_names
                .get(ns)
                .map(|prev| prefer && !content::has_cjk_text(prev))
                .unwrap_or(true);
            if should_insert {
                idx.mod_cn_names.insert(ns.clone(), mod_name.to_string());
            }
        }
        if let Some(en_name) = jar_mod_en {
            if !en_name.is_empty() && !content::has_cjk_text(en_name) && !idx.mod_en_names.contains_key(ns) {
                idx.mod_en_names.insert(ns.clone(), en_name.to_string());
            }
        }
    }

    for (zip_i, ns, tier, is_json) in targets {
        let Ok(mut entry) = archive.by_index(zip_i) else {
            continue;
        };
        if entry.size() > 8 * 1024 * 1024 {
            continue;
        }
        let mut raw = String::new();
        if entry.read_to_string(&mut raw).is_err() {
            continue;
        }
        let raw_clean = raw.trim_start_matches('\u{feff}');
        match tier {
            0 => {
                let owner = if is_resourcepack { None } else { Some(&mut idx.key_owner_ns) };
                if is_json {
                    parse_lang_json_into(raw_clean, needed, &ns, &mut idx.zh_cn, owner, Some(&mut idx.category_cn), is_resourcepack);
                } else {
                    parse_legacy_lang_into(raw_clean, needed, &ns, &mut idx.zh_cn, owner, Some(&mut idx.category_cn), is_resourcepack);
                }
            }
            1 => {
                let owner = if is_resourcepack { None } else { Some(&mut idx.key_owner_ns) };
                if is_json {
                    parse_lang_json_into(raw_clean, needed, &ns, &mut idx.zh_tw, owner, None, is_resourcepack);
                } else {
                    parse_legacy_lang_into(raw_clean, needed, &ns, &mut idx.zh_tw, owner, None, is_resourcepack);
                }
            }
            _ => {
                let owner = if is_resourcepack { None } else { Some(&mut idx.key_owner_ns) };
                if is_json {
                    parse_lang_json_into(raw_clean, needed, &ns, &mut idx.en_us, owner, Some(&mut idx.category_en), false);
                } else {
                    parse_legacy_lang_into(raw_clean, needed, &ns, &mut idx.en_us, owner, Some(&mut idx.category_en), false);
                }
            }
        }
    }
}

fn build_instance_lang_index(game_dir: &Path, needed_tkeys: &HashSet<String>) -> InstanceLangIndex {
    let mut idx = InstanceLangIndex::default();
    if needed_tkeys.is_empty() {
        return idx;
    }

    // 1. Scan enabled Mod JARs in `<game_dir>/mods` (only read metadata if JAR has lang files)
    let mods_dir = game_dir.join("mods");
    if let Ok(entries) = fs::read_dir(&mods_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let fname = entry.file_name().to_string_lossy().to_string();
            let lower = fname.to_ascii_lowercase();
            if !lower.ends_with(".jar") {
                continue;
            }
            let Ok(f) = File::open(&path) else {
                continue;
            };
            let Ok(mut archive) = zip::ZipArchive::new(f) else {
                continue;
            };
            let has_lang = (0..archive.len()).any(|i| {
                archive
                    .by_index_raw(i)
                    .ok()
                    .map(|e| {
                        let n = e.name();
                        n.starts_with("assets/") && n.contains("/lang/")
                    })
                    .unwrap_or(false)
            });
            if !has_lang {
                continue;
            }
            let file_cn = extract_filename_cn_prefix(&fname);
            let mut primary_display = file_cn.clone();
            let mut primary_en: Option<String> = None;
            let metas = content::read_mod_jar_metadata(&path);
            for m in &metas {
                let mid = m.get("id").and_then(|v| v.as_str()).unwrap_or("").trim().to_ascii_lowercase();
                let title = m.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
                let cn_title = m.get("cnTitle").and_then(|v| v.as_str()).unwrap_or("").trim();
                let clean_en = (!title.is_empty()).then(|| strip_mc_fmt(title));
                if primary_en.is_none() {
                    primary_en = clean_en.clone().filter(|s| !content::has_cjk_text(s));
                }
                let best_name = file_cn
                    .clone()
                    .or_else(|| (!cn_title.is_empty()).then(|| cn_title.to_string()))
                    .or_else(|| clean_en.clone());
                if primary_display.is_none() {
                    primary_display = best_name.clone();
                }
                if !mid.is_empty() {
                    if let Some(bn) = best_name {
                        let prefer = content::has_cjk_text(&bn);
                        let replace = idx
                            .mod_cn_names
                            .get(&mid)
                            .map(|prev| prefer && !content::has_cjk_text(prev))
                            .unwrap_or(true);
                        if replace {
                            idx.mod_cn_names.insert(mid.clone(), bn);
                        }
                    }
                    if let Some(en) = clean_en.filter(|s| !content::has_cjk_text(s)) {
                        idx.mod_en_names.entry(mid).or_insert(en);
                    }
                }
            }
            scan_zip_lang_entries(
                &mut archive,
                needed_tkeys,
                &mut idx,
                false,
                primary_display.as_deref(),
                primary_en.as_deref(),
            );
        }
    }

    // 2. Scan resource packs (e.g. Modpack Chinese localization packs!) with higher zh_cn priority
    let rp_dir = game_dir.join("resourcepacks");
    if let Ok(entries) = fs::read_dir(&rp_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                let lower = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if !lower.ends_with(".zip") {
                    continue;
                }
                if let Ok(f) = File::open(&path) {
                    if let Ok(mut archive) = zip::ZipArchive::new(f) {
                        scan_zip_lang_entries(&mut archive, needed_tkeys, &mut idx, true, None, None);
                    }
                }
            } else if path.is_dir() {
                let assets = path.join("assets");
                if let Ok(ns_dirs) = fs::read_dir(&assets) {
                    for ns_ent in ns_dirs.flatten() {
                        if !ns_ent.path().is_dir() {
                            continue;
                        }
                        let ns = ns_ent.file_name().to_string_lossy().to_ascii_lowercase();
                        let zh_file = ns_ent.path().join("lang").join("zh_cn.json");
                        if let Ok(raw) = fs::read_to_string(&zh_file) {
                            parse_lang_json_into(
                                raw.trim_start_matches('\u{feff}'),
                                needed_tkeys,
                                &ns,
                                &mut idx.zh_cn,
                                None,
                                Some(&mut idx.category_cn),
                                true,
                            );
                        }
                    }
                }
            }
        }
    }

    idx
}

struct ResolvedModKeyMeta {
    label: String,
    en_label: String,
    source: String,
    en_source: String,
    mod_id: String,
}

fn resolve_localized_mod_key(key_id: &str, idx: &InstanceLangIndex) -> ResolvedModKeyMeta {
    let tkey = key_id.strip_prefix("key_").unwrap_or(key_id);
    let (fallback_label, fallback_source) = infer_mod_key_meta(key_id);

    // 1. Best Chinese/primary label + English original label
    let en_raw = idx.en_us.get(tkey).cloned().unwrap_or_default();
    let label = idx
        .zh_cn
        .get(tkey)
        .or_else(|| idx.zh_tw.get(tkey))
        .or_else(|| idx.en_us.get(tkey))
        .cloned()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback_label.clone());
    let en_label = if !en_raw.is_empty() && !en_raw.eq_ignore_ascii_case(&label) {
        en_raw
    } else if content::has_cjk_text(&label) && !fallback_label.eq_ignore_ascii_case(&label) && !content::has_cjk_text(&fallback_label) {
        fallback_label
    } else {
        String::new()
    };

    // 2. Determine owning Mod namespace (prefer actual JAR that defined this translation key)
    let ns = idx
        .key_owner_ns
        .get(tkey)
        .cloned()
        .unwrap_or_else(|| guess_mod_namespace_from_key(key_id));

    // 3. Best Chinese Mod group name + English original Mod name
    let source = idx
        .mod_cn_names
        .get(&ns)
        .filter(|s| content::has_cjk_text(s))
        .cloned()
        .or_else(|| content::lookup_local_mod_cn_title(&ns, &ns))
        .or_else(|| {
            [
                format!("key.categories.{ns}"),
                format!("key.category.{ns}"),
                format!("keys.category.{ns}"),
                format!("category.{ns}"),
            ]
            .into_iter()
            .find_map(|ck| idx.category_cn.get(&ck).cloned())
        })
        .or_else(|| idx.mod_cn_names.get(&ns).cloned())
        .unwrap_or(fallback_source);

    let en_source_raw = idx
        .mod_en_names
        .get(&ns)
        .cloned()
        .or_else(|| {
            [
                format!("key.categories.{ns}"),
                format!("key.category.{ns}"),
                format!("keys.category.{ns}"),
                format!("category.{ns}"),
            ]
            .into_iter()
            .find_map(|ck| idx.category_en.get(&ck).cloned())
        })
        .unwrap_or_else(|| humanize_identifier(&ns));
    let en_source = if !en_source_raw.is_empty()
        && !en_source_raw.eq_ignore_ascii_case(&source)
        && !content::has_cjk_text(&en_source_raw)
    {
        en_source_raw
    } else {
        String::new()
    };

    ResolvedModKeyMeta {
        label,
        en_label,
        source,
        en_source,
        mod_id: ns,
    }
}

#[derive(Debug, Clone)]
pub struct InstanceSyncTarget {
    pub id: String,
    pub name: String,
    pub version: String,
    pub loader: String,
    pub game_dir: String,
}

#[derive(Debug, Clone, Default)]
pub struct SingleSyncOutcome {
    pub applied: usize,
    pub unbound_conflicts: usize,
    pub issues: Vec<KeybindIssue>,
}

/// Sync global keybinds into a single instance's `options.txt`.
/// Incremental: only touches keys explicitly configured in `config.overrides`, plus
/// automatically unbinding any conflicting vanilla/Mod keys when `auto_unbind_conflicts` is true.
pub fn sync_instance_options(
    config: &KeybindConfig,
    target: &InstanceSyncTarget,
) -> Result<SingleSyncOutcome, String> {
    if !config.enabled || config.overrides.is_empty() {
        return Ok(SingleSyncOutcome::default());
    }

    let game_dir = Path::new(&target.game_dir);
    if !game_dir.is_dir() {
        return Ok(SingleSyncOutcome::default());
    }

    let options_path = game_dir.join("options.txt");
    let options_existed = options_path.is_file();
    let legacy_lwjgl2 = uses_lwjgl2(&target.version);
    let is_modded_instance = target.loader != "vanilla";

    let mut lines: Vec<String> = if options_existed {
        fs::read_to_string(&options_path)
            .map_err(|e| format!("读取 options.txt 失败：{e}"))?
            .lines()
            .map(String::from)
            .collect()
    } else {
        Vec::new()
    };

    // Map existing key_* -> line index
    let mut key_index: HashMap<String, usize> = HashMap::new();
    for (idx, line) in lines.iter().enumerate() {
        if let Some((k, _)) = line.split_once(':') {
            if k.starts_with("key_") {
                key_index.insert(k.to_string(), idx);
            }
        }
    }

    let ignored_set: HashSet<&str> = config
        .ignored_per_instance
        .get(&target.id)
        .map(|v| v.iter().map(String::as_str).collect())
        .unwrap_or_default();

    let mut outcome = SingleSyncOutcome::default();
    let mut dirty = false;
    // Exact `options.txt` key names written by our global overrides (protected from conflict unbinding)
    let mut protected_keys: HashSet<String> = HashSet::new();
    // Claimed canonical values (base + optional modifier) to clear from all other conflicting keys
    let mut claimed_values: HashSet<String> = HashSet::new();

    for (key_id, ov) in &config.overrides {
        // Only sync entries explicitly modified by user (untouched auto-imported Mod keys stay untouched)
        if !ov.modified || ignored_set.contains(key_id.as_str()) {
            continue;
        }
        let norm_val = normalize_options_value(&ov.value);
        let formatted = format_for_options(&norm_val, legacy_lwjgl2);

        if !ov.is_mod && is_vanilla_key(key_id) {
            // Vanilla override: always write (create line if options.txt doesn't have it yet)
            if let Some(&idx) = key_index.get(key_id) {
                let new_line = format!("{key_id}:{formatted}");
                if lines[idx] != new_line {
                    lines[idx] = new_line;
                    dirty = true;
                }
            } else {
                key_index.insert(key_id.clone(), lines.len());
                lines.push(format!("{key_id}:{formatted}"));
                dirty = true;
            }
            protected_keys.insert(key_id.clone());
            if !is_unbound_value(&norm_val) {
                claimed_values.insert(norm_val);
            }
            outcome.applied += 1;
        } else {
            // Mod keybind: only apply if primary key_id OR any alias exists in this instance's options.txt
            let mut matched_keys: Vec<String> = Vec::new();
            if key_index.contains_key(key_id) {
                matched_keys.push(key_id.clone());
            }
            for alias in &ov.aliases {
                if key_index.contains_key(alias) && !matched_keys.contains(alias) {
                    matched_keys.push(alias.clone());
                }
            }

            if !matched_keys.is_empty() {
                for mk in matched_keys {
                    if let Some(&idx) = key_index.get(&mk) {
                        let new_line = format!("{mk}:{formatted}");
                        if lines[idx] != new_line {
                            lines[idx] = new_line;
                            dirty = true;
                        }
                        protected_keys.insert(mk);
                    }
                }
                if !is_unbound_value(&norm_val) {
                    claimed_values.insert(norm_val);
                }
                outcome.applied += 1;
            } else if options_existed && is_modded_instance && !is_unbound_value(&norm_val) {
                // Key is missing in an existing modded instance: look for a likely renamed candidate
                let mut best: Option<(String, u8, String)> = None;
                for (existing_k, &idx) in &key_index {
                    if is_vanilla_key(existing_k) || config.overrides.contains_key(existing_k) {
                        continue;
                    }
                    let sim = key_similarity(key_id, existing_k);
                    if sim >= 45 {
                        let existing_val = lines[idx]
                            .split_once(':')
                            .map(|(_, v)| normalize_options_value(v))
                            .unwrap_or_else(|| "key.keyboard.unknown".into());
                        if best.as_ref().map(|b| sim > b.1).unwrap_or(true) {
                            best = Some((existing_k.clone(), sim, existing_val));
                        }
                    }
                }
                if let Some((cand_key, sim, cand_val)) = best {
                    let label = if !ov.label.is_empty() {
                        ov.label.clone()
                    } else {
                        infer_mod_key_meta(key_id).0
                    };
                    outcome.issues.push(KeybindIssue {
                        id: format!("{}::{}", target.id, key_id),
                        key_id: key_id.clone(),
                        label,
                        bound_value: norm_val,
                        instance_id: target.id.clone(),
                        instance_name: target.name.clone(),
                        candidate_key: Some(cand_key),
                        similarity: Some(sim),
                        candidate_value: Some(cand_val),
                    });
                }
            }
        }
    }

    // Conflict unbinding is now user-selected (never blindly unbind other keys during sync)
    let _ = (&protected_keys, &claimed_values);

    if dirty {
        let mut content = lines.join("\n");
        if !content.ends_with('\n') {
            content.push('\n');
        }
        let tmp = game_dir.join("options.txt.pizza.tmp");
        fs::write(&tmp, content.as_bytes())
            .map_err(|e| format!("写入 options.txt 临时文件失败：{e}"))?;
        if options_path.exists() {
            let _ = fs::remove_file(&options_path);
        }
        fs::rename(&tmp, &options_path)
            .map_err(|e| format!("替换 options.txt 失败：{e}"))?;
    }

    Ok(outcome)
}

/// Sync across multiple instances and aggregate summary + discovered rename issues.
pub fn sync_all_instances(
    config: &mut KeybindConfig,
    targets: &[InstanceSyncTarget],
) -> KeybindSyncSummary {
    let mut summary = KeybindSyncSummary {
        synced_at: chrono::Utc::now().to_rfc3339(),
        instances: 0,
        applied: 0,
        unbound_conflicts: 0,
        issues_found: 0,
    };
    let mut all_issues: Vec<KeybindIssue> = Vec::new();
    let mut seen_dirs: HashSet<String> = HashSet::new();

    for target in targets {
        let dir_key = target.game_dir.trim().replace('/', "\\").to_ascii_lowercase();
        if dir_key.is_empty() || !seen_dirs.insert(dir_key) {
            continue;
        }
        if !Path::new(&target.game_dir).is_dir() {
            continue;
        }
        if let Ok(out) = sync_instance_options(config, target) {
            summary.instances += 1;
            summary.applied += out.applied;
            summary.unbound_conflicts += out.unbound_conflicts;
            all_issues.extend(out.issues);
        }
    }

    summary.issues_found = all_issues.len();
    config.issues = all_issues;
    config.last_sync = Some(summary.clone());
    summary
}

/// Read all `key_*` lines from an instance's `options.txt` into a normalized map.
pub fn read_options_key_map(game_dir: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let options_path = game_dir.join("options.txt");
    let Ok(raw) = fs::read_to_string(&options_path) else {
        return map;
    };
    for line in raw.lines() {
        if let Some((k, v)) = line.split_once(':') {
            if k.starts_with("key_") {
                map.insert(k.to_string(), normalize_options_value(v));
            }
        }
    }
    map
}

/// After Minecraft exits, capture any keybind edits the player made in-game (`post_exit != pre_launch`)
/// and absorb newly-materialized Mod keybinds with localized Chinese names.
pub fn absorb_in_game_changes(
    config: &mut KeybindConfig,
    target: &InstanceSyncTarget,
    pre_launch: &HashMap<String, String>,
    post_exit: &HashMap<String, String>,
) -> usize {
    if !config.sync_from_game || post_exit.is_empty() {
        return 0;
    }

    // Collect any Mod keys we may need to localize
    let mut need_tkeys: HashSet<String> = HashSet::new();
    for k in post_exit.keys() {
        if !is_vanilla_key(k) {
            let needs_label = config
                .overrides
                .get(k)
                .map(|ov| ov.label.is_empty() || !content::has_cjk_text(&ov.label))
                .unwrap_or(true);
            if needs_label {
                if let Some(tk) = k.strip_prefix("key_") {
                    need_tkeys.insert(tk.to_string());
                }
            }
        }
    }
    let lang = if !need_tkeys.is_empty() {
        build_instance_lang_index(Path::new(&target.game_dir), &need_tkeys)
    } else {
        InstanceLangIndex::default()
    };

    let mut changed_count = 0usize;
    for (key_id, post_val) in post_exit {
        let pre_val = pre_launch.get(key_id);
        let player_edited = match pre_val {
            Some(pv) => pv != post_val,
            None => false,
        };

        if let Some(def) = find_vanilla(key_id) {
            if player_edited {
                if post_val == def.default_value {
                    config.overrides.remove(key_id);
                } else {
                    config.overrides.insert(
                        key_id.clone(),
                        KeybindOverride {
                            value: post_val.clone(),
                            default_value: def.default_value.to_string(),
                            modified: true,
                            label: def.label.to_string(),
                            en_label: String::new(),
                            source: String::new(),
                            en_source: String::new(),
                            mod_id: String::new(),
                            aliases: Vec::new(),
                            is_mod: false,
                            cleared_by: None,
                        },
                    );
                }
                changed_count += 1;
            }
            continue;
        }

        // Mod key
        if player_edited {
            let meta = resolve_localized_mod_key(key_id, &lang);
            let entry = config.overrides.entry(key_id.clone()).or_insert_with(|| KeybindOverride {
                value: post_val.clone(),
                default_value: pre_val.cloned().unwrap_or_else(|| post_val.clone()),
                modified: true,
                label: meta.label.clone(),
                en_label: meta.en_label.clone(),
                source: meta.source.clone(),
                en_source: meta.en_source.clone(),
                mod_id: meta.mod_id.clone(),
                aliases: Vec::new(),
                is_mod: true,
                cleared_by: None,
            });
            entry.value = post_val.clone();
            entry.modified = true;
            entry.cleared_by = None;
            if entry.label.is_empty() || (!content::has_cjk_text(&entry.label) && content::has_cjk_text(&meta.label)) {
                entry.label = meta.label;
            }
            if entry.en_label.is_empty() && !meta.en_label.is_empty() {
                entry.en_label = meta.en_label;
            }
            if entry.source.is_empty() || (!content::has_cjk_text(&entry.source) && content::has_cjk_text(&meta.source)) {
                entry.source = meta.source;
            }
            if entry.en_source.is_empty() && !meta.en_source.is_empty() {
                entry.en_source = meta.en_source;
            }
            if entry.mod_id.is_empty() {
                entry.mod_id = meta.mod_id;
            }
            changed_count += 1;
        } else if !config.overrides.contains_key(key_id) {
            // Newly materialized Mod keybind from launching the game: import cleanly as untouched
            let meta = resolve_localized_mod_key(key_id, &lang);
            config.overrides.insert(
                key_id.clone(),
                KeybindOverride {
                    value: post_val.clone(),
                    default_value: post_val.clone(),
                    modified: false,
                    label: meta.label,
                    en_label: meta.en_label,
                    source: meta.source,
                    en_source: meta.en_source,
                    mod_id: meta.mod_id,
                    aliases: Vec::new(),
                    is_mod: true,
                    cleared_by: None,
                },
            );
        }
    }

    changed_count
}

/// Scan `options.txt`, Mod JARs, and ResourcePacks across all instances to collect
/// all Mod `key_*` entries with authentic Chinese labels and Chinese Mod group names.
pub fn scan_mod_keys(targets: &[InstanceSyncTarget]) -> Vec<ScannedModKey> {
    let mut found: BTreeMap<String, ScannedModKey> = BTreeMap::new();
    let mut seen_dirs: HashSet<String> = HashSet::new();

    for target in targets {
        let dir_key = target.game_dir.trim().replace('/', "\\").to_ascii_lowercase();
        if dir_key.is_empty() || !seen_dirs.insert(dir_key) {
            continue;
        }
        let game_dir = Path::new(&target.game_dir);
        let options_path = game_dir.join("options.txt");
        let Ok(raw) = fs::read_to_string(&options_path) else {
            continue;
        };

        let mut mod_lines: Vec<(String, String)> = Vec::new();
        let mut needed_tkeys: HashSet<String> = HashSet::new();
        for line in raw.lines() {
            let Some((k, v)) = line.split_once(':') else {
                continue;
            };
            if !k.starts_with("key_") || is_vanilla_key(k) {
                continue;
            }
            let tkey = k.strip_prefix("key_").unwrap_or(k);
            needed_tkeys.insert(tkey.to_string());
            mod_lines.push((k.to_string(), normalize_options_value(v)));
        }
        if mod_lines.is_empty() {
            continue;
        }

        let lang_idx = build_instance_lang_index(game_dir, &needed_tkeys);

        for (key_id, value) in mod_lines {
            let meta = resolve_localized_mod_key(&key_id, &lang_idx);
            if let Some(existing) = found.get_mut(&key_id) {
                // Upgrade earlier non-CJK entry if this instance has Chinese translations
                if !content::has_cjk_text(&existing.label) && content::has_cjk_text(&meta.label) {
                    existing.label = meta.label;
                }
                if existing.en_label.is_empty() && !meta.en_label.is_empty() {
                    existing.en_label = meta.en_label;
                }
                if !content::has_cjk_text(&existing.source) && content::has_cjk_text(&meta.source) {
                    existing.source = meta.source;
                }
                if existing.en_source.is_empty() && !meta.en_source.is_empty() {
                    existing.en_source = meta.en_source;
                }
                if existing.mod_id.is_empty() && !meta.mod_id.is_empty() {
                    existing.mod_id = meta.mod_id;
                }
                continue;
            }
            found.insert(
                key_id.clone(),
                ScannedModKey {
                    key_id,
                    label: meta.label,
                    en_label: meta.en_label,
                    source: meta.source,
                    en_source: meta.en_source,
                    mod_id: meta.mod_id,
                    value,
                    instance_id: target.id.clone(),
                    instance_name: target.name.clone(),
                },
            );
        }
    }

    found.into_values().collect()
}

/// Auto-import all scanned Mod keybinds into `config.overrides` without auto-unbinding anything,
/// and upgrade Chinese labels/Mod group names on previously imported entries.
pub fn import_scanned_mod_keys(
    config: &mut KeybindConfig,
    scanned: &[ScannedModKey],
) -> (usize, usize) {
    let mut added = 0usize;
    let mut refreshed = 0usize;

    for item in scanned {
        if is_vanilla_key(&item.key_id) {
            continue;
        }
        if let Some(existing) = config.overrides.get_mut(&item.key_id) {
            let mut touched = false;
            if existing.label.is_empty()
                || existing.label.contains(" · ")
                || (!content::has_cjk_text(&existing.label) && content::has_cjk_text(&item.label))
            {
                if existing.label != item.label && !item.label.is_empty() {
                    existing.label = item.label.clone();
                    touched = true;
                }
            }
            if existing.source.is_empty()
                || (!content::has_cjk_text(&existing.source) && content::has_cjk_text(&item.source))
            {
                if existing.source != item.source && !item.source.is_empty() {
                    existing.source = item.source.clone();
                    touched = true;
                }
            }
            if existing.en_label.is_empty() && !item.en_label.is_empty() {
                existing.en_label = item.en_label.clone();
                touched = true;
            }
            if existing.en_source.is_empty() && !item.en_source.is_empty() {
                existing.en_source = item.en_source.clone();
                touched = true;
            }
            if existing.mod_id.is_empty() && !item.mod_id.is_empty() {
                existing.mod_id = item.mod_id.clone();
                touched = true;
            }
            if existing.default_value.is_empty() {
                existing.default_value = item.value.clone();
                // Legacy entries imported before `modified`/`default_value` existed defaulted to `modified=true`;
                // if their value still matches `options.txt`, clear the bogus modified flag.
                if existing.is_mod
                    && existing.cleared_by.is_none()
                    && normalize_options_value(&existing.value) == normalize_options_value(&item.value)
                {
                    existing.modified = false;
                }
                touched = true;
            } else if existing.is_mod
                && existing.modified
                && existing.cleared_by.is_none()
                && normalize_options_value(&existing.value)
                    == normalize_options_value(&existing.default_value)
            {
                existing.modified = false;
                touched = true;
            }
            if touched {
                refreshed += 1;
            }
            continue;
        }

        config.overrides.insert(
            item.key_id.clone(),
            KeybindOverride {
                value: item.value.clone(),
                default_value: item.value.clone(),
                modified: false,
                label: item.label.clone(),
                en_label: item.en_label.clone(),
                source: item.source.clone(),
                en_source: item.en_source.clone(),
                mod_id: item.mod_id.clone(),
                aliases: Vec::new(),
                is_mod: true,
                cleared_by: None,
            },
        );
        added += 1;
    }

    (added, refreshed)
}

/// Apply a single keybind change inside `config.overrides`.
/// Preserves multi-binding on the same key (never auto-unbinds other entries).
pub fn set_override(
    config: &mut KeybindConfig,
    key_id: &str,
    new_value: &str,
    label: Option<&str>,
    source: Option<&str>,
    is_mod: bool,
) -> Vec<String> {
    let norm = normalize_options_value(new_value);
    let vanilla_def = find_vanilla(key_id);

    // If resetting a vanilla key back to its default, remove from overrides (incremental!)
    if !is_mod {
        if let Some(def) = vanilla_def {
            if norm == def.default_value {
                config.overrides.remove(key_id);
                return Vec::new();
            }
        }
    }

    let existing = config.overrides.get(key_id).cloned();
    let existing_aliases = existing.as_ref().map(|o| o.aliases.clone()).unwrap_or_default();
    let existing_label = existing.as_ref().map(|o| o.label.clone()).unwrap_or_default();
    let existing_en_label = existing.as_ref().map(|o| o.en_label.clone()).unwrap_or_default();
    let existing_source = existing.as_ref().map(|o| o.source.clone()).unwrap_or_default();
    let existing_en_source = existing.as_ref().map(|o| o.en_source.clone()).unwrap_or_default();
    let existing_mod_id = existing.as_ref().map(|o| o.mod_id.clone()).unwrap_or_default();
    let existing_default = existing
        .as_ref()
        .map(|o| o.default_value.clone())
        .filter(|s| !s.is_empty())
        .or_else(|| vanilla_def.map(|d| d.default_value.to_string()))
        .unwrap_or_default();

    let resolved_label = label
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| vanilla_def.map(|d| d.label.to_string()))
        .or_else(|| (!existing_label.is_empty()).then_some(existing_label))
        .unwrap_or_else(|| infer_mod_key_meta(key_id).0);
    let resolved_source = source
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| (!existing_source.is_empty()).then_some(existing_source))
        .unwrap_or_else(|| if is_mod { infer_mod_key_meta(key_id).1 } else { String::new() });
    let resolved_mod_id = if !existing_mod_id.is_empty() {
        existing_mod_id
    } else if is_mod {
        guess_mod_namespace_from_key(key_id)
    } else {
        String::new()
    };

    let modified = if is_mod && !existing_default.is_empty() {
        norm != normalize_options_value(&existing_default)
    } else {
        true
    };

    config.overrides.insert(
        key_id.to_string(),
        KeybindOverride {
            value: norm,
            default_value: existing_default,
            modified,
            label: resolved_label,
            en_label: existing_en_label,
            source: resolved_source,
            en_source: existing_en_source,
            mod_id: resolved_mod_id,
            aliases: existing_aliases,
            is_mod,
            cleared_by: None,
        },
    );

    Vec::new()
}

/// Reset a single keybind back to its default (vanilla default or scanned Mod default).
pub fn reset_single_override(config: &mut KeybindConfig, key_id: &str) {
    if is_vanilla_key(key_id) {
        config.overrides.remove(key_id);
        return;
    }
    if let Some(entry) = config.overrides.get_mut(key_id) {
        if !entry.default_value.is_empty() {
            entry.value = entry.default_value.clone();
            entry.modified = false;
            entry.cleared_by = None;
            return;
        }
    }
    config.overrides.remove(key_id);
}

/// User-initiated conflict resolution: keep `keep_key_id` bound to its key,
/// and explicitly unbind every OTHER vanilla or Mod entry sharing that exact (key + modifier).
pub fn keep_only_for_key(config: &mut KeybindConfig, keep_key_id: &str) -> Result<Vec<String>, String> {
    let (target_val, target_label) = if let Some(ov) = config.overrides.get(keep_key_id) {
        let lbl = if !ov.label.is_empty() {
            ov.label.clone()
        } else {
            find_vanilla(keep_key_id)
                .map(|d| d.label.to_string())
                .unwrap_or_else(|| infer_mod_key_meta(keep_key_id).0)
        };
        (normalize_options_value(&ov.value), lbl)
    } else if let Some(def) = find_vanilla(keep_key_id) {
        (normalize_options_value(def.default_value), def.label.to_string())
    } else {
        return Err("未找到要保留的键位".into());
    };

    if is_unbound_value(&target_val) {
        return Ok(Vec::new());
    }

    let mut cleared_names = Vec::new();

    // 1. Unbind any OTHER entry in `config.overrides` holding the exact same (key + modifier)
    let conflicting_ids: Vec<String> = config
        .overrides
        .iter()
        .filter(|(k, v)| k.as_str() != keep_key_id && normalize_options_value(&v.value) == target_val)
        .map(|(k, _)| k.clone())
        .collect();
    for cid in conflicting_ids {
        if let Some(entry) = config.overrides.get_mut(&cid) {
            let cname = if !entry.label.is_empty() {
                entry.label.clone()
            } else {
                find_vanilla(&cid)
                    .map(|d| d.label.to_string())
                    .unwrap_or_else(|| cid.clone())
            };
            entry.value = "key.keyboard.unknown".into();
            entry.modified = true;
            entry.cleared_by = Some(target_label.clone());
            cleared_names.push(cname);
        }
    }

    // 2. Unbind any untouched vanilla key whose default equals `target_val`
    for def in VANILLA_KEYS {
        if def.key_id == keep_key_id || config.overrides.contains_key(def.key_id) {
            continue;
        }
        if def.default_value == target_val {
            config.overrides.insert(
                def.key_id.to_string(),
                KeybindOverride {
                    value: "key.keyboard.unknown".into(),
                    default_value: def.default_value.to_string(),
                    modified: true,
                    label: def.label.to_string(),
                    en_label: String::new(),
                    source: String::new(),
                    en_source: String::new(),
                    mod_id: String::new(),
                    aliases: Vec::new(),
                    is_mod: false,
                    cleared_by: Some(target_label.clone()),
                },
            );
            cleared_names.push(def.label.to_string());
        }
    }

    Ok(cleared_names)
}

/// Resolve a renamed / missing Mod keybind issue with one of 4 user actions:
/// `alias` | `diff` | `ignore` | `remove`.
pub fn resolve_issue(config: &mut KeybindConfig, issue_id: &str, action: &str) -> Result<String, String> {
    let Some(pos) = config.issues.iter().position(|i| i.id == issue_id) else {
        return Err("未找到对应的待迁移键位".into());
    };
    let issue = config.issues.remove(pos);

    match action {
        "alias" => {
            let Some(cand) = issue.candidate_key.clone() else {
                return Err("该条目没有可关联的候选新键".into());
            };
            if let Some(ov) = config.overrides.get_mut(&issue.key_id) {
                if !ov.aliases.contains(&cand) {
                    ov.aliases.push(cand.clone());
                }
            }
            Ok(format!("已将 {} 关联为兼容别名（新旧版本同时生效）", cand))
        }
        "diff" => {
            let Some(cand) = issue.candidate_key.clone() else {
                return Err("该条目没有可回采的候选新键".into());
            };
            let new_val = issue
                .candidate_value
                .clone()
                .unwrap_or_else(|| issue.bound_value.clone());
            if let Some(ov) = config.overrides.get_mut(&issue.key_id) {
                ov.value = normalize_options_value(&new_val);
                if !ov.aliases.contains(&cand) {
                    ov.aliases.push(cand.clone());
                }
            }
            Ok(format!("已回采实例中的新按键并关联别名 {}", cand))
        }
        "ignore" => {
            let list = config
                .ignored_per_instance
                .entry(issue.instance_id.clone())
                .or_default();
            if !list.contains(&issue.key_id) {
                list.push(issue.key_id.clone());
            }
            Ok(format!("已在「{}」忽略该键位", issue.instance_name))
        }
        "remove" => {
            config.overrides.remove(&issue.key_id);
            config.issues.retain(|i| i.key_id != issue.key_id);
            Ok(format!("已从全局键位配置中移除「{}」", issue.label))
        }
        _ => Err(format!("未知处理动作：{action}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn incremental_sync_preserves_multi_bind_and_supports_user_keep_only() {
        let tmp = std::env::temp_dir().join(format!("pizza-kb-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let opt = tmp.join("options.txt");
        fs::write(
            &opt,
            "renderDistance:12\nkey_key.forward:key.keyboard.w\nkey_key.sprint:key.keyboard.left.control\nkey_key.jei.showRecipe:key.keyboard.r\nkey_key.ipn.sort:key.keyboard.r:CONTROL\n",
        )
        .unwrap();

        let target = InstanceSyncTarget {
            id: "inst-1".into(),
            name: "1.21.4 Fabric".into(),
            version: "1.21.4".into(),
            loader: "fabric".into(),
            game_dir: tmp.to_string_lossy().to_string(),
        };

        let mut cfg = KeybindConfig::default();
        // Auto-import all mod keys (untouched)
        let scanned = scan_mod_keys(&[target.clone()]);
        let (added, _) = import_scanned_mod_keys(&mut cfg, &scanned);
        assert_eq!(added, 2);

        // Binding Sprint to R does NOT auto-unbind JEI R (multi-bind preserved!)
        let cleared = set_override(&mut cfg, "key_key.sprint", "key.keyboard.r", None, None, false);
        assert!(cleared.is_empty());

        let out = sync_instance_options(&cfg, &target).unwrap();
        assert_eq!(out.applied, 1);
        let text = fs::read_to_string(&opt).unwrap();
        assert!(text.contains("key_key.sprint:key.keyboard.r"));
        assert!(text.contains("key_key.jei.showRecipe:key.keyboard.r"));

        // User explicitly clicks "仅留此项" on Sprint -> unbinds JEI plain R, keeps IPN Ctrl+R!
        let unbound = keep_only_for_key(&mut cfg, "key_key.sprint").unwrap();
        assert_eq!(unbound.len(), 1);
        let out2 = sync_instance_options(&cfg, &target).unwrap();
        assert_eq!(out2.applied, 2);
        let text2 = fs::read_to_string(&opt).unwrap();
        assert!(text2.contains("key_key.sprint:key.keyboard.r"));
        assert!(text2.contains("key_key.jei.showRecipe:key.keyboard.unknown"));
        assert!(text2.contains("key_key.ipn.sort:key.keyboard.r:CONTROL"));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn scans_jar_zh_cn_translations_and_groups_by_chinese_mod_name() {
        let tmp = std::env::temp_dir().join(format!("pizza-kb-zh-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(tmp.join("mods")).unwrap();
        fs::write(
            tmp.join("options.txt"),
            "key_key.touhou_little_maid.maid_gui:key.keyboard.m\nkey_iris.keybind.reload:key.keyboard.r\n",
        )
        .unwrap();

        // Create fake Mod JAR with [车万女仆] prefix + assets/touhou_little_maid/lang/zh_cn.json
        {
            let f = File::create(tmp.join("mods").join("[车万女仆] touhoulittlemaid-1.5.3.jar")).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("META-INF/neoforge.mods.toml", opts).unwrap();
            zw.write_all(b"[[mods]]\nmodId=\"touhou_little_maid\"\ndisplayName=\"Touhou Little Maid\"\n")
                .unwrap();
            zw.start_file("assets/touhou_little_maid/lang/zh_cn.json", opts)
                .unwrap();
            zw.write_all(r#"{"key.touhou_little_maid.maid_gui":"打开女仆界面"}"#.as_bytes())
                .unwrap();
            zw.start_file("assets/touhou_little_maid/lang/en_us.json", opts)
                .unwrap();
            zw.write_all(r#"{"key.touhou_little_maid.maid_gui":"Open Maid GUI"}"#.as_bytes())
                .unwrap();
            zw.finish().unwrap();
        }

        let target = InstanceSyncTarget {
            id: "inst-zh".into(),
            name: "中文整合包".into(),
            version: "1.21.1".into(),
            loader: "neoforge".into(),
            game_dir: tmp.to_string_lossy().to_string(),
        };

        let scanned = scan_mod_keys(&[target]);
        let maid = scanned
            .iter()
            .find(|k| k.key_id == "key_key.touhou_little_maid.maid_gui")
            .unwrap();
        assert_eq!(maid.label, "打开女仆界面");
        assert_eq!(maid.en_label, "Open Maid GUI");
        assert_eq!(maid.source, "车万女仆");
        assert_eq!(maid.en_source, "Touhou Little Maid");
        assert_eq!(maid.mod_id, "touhou_little_maid");

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn absorbs_in_game_keybind_changes_on_exit() {
        let tmp = std::env::temp_dir().join(format!("pizza-kb-2way-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let target = InstanceSyncTarget {
            id: "inst-2way".into(),
            name: "测试实例".into(),
            version: "1.21.1".into(),
            loader: "fabric".into(),
            game_dir: tmp.to_string_lossy().to_string(),
        };

        let mut pre = HashMap::new();
        pre.insert("key_key.sprint".into(), "key.keyboard.left.control".into());
        pre.insert("key_key.jei.showRecipe".into(), "key.keyboard.r".into());

        let mut post = pre.clone();
        // Player changed Sprint to V and JEI Show Recipe to G inside Minecraft
        post.insert("key_key.sprint".into(), "key.keyboard.v".into());
        post.insert("key_key.jei.showRecipe".into(), "key.keyboard.g".into());

        let mut cfg = KeybindConfig::default();
        let changed = absorb_in_game_changes(&mut cfg, &target, &pre, &post);
        assert_eq!(changed, 2);
        assert_eq!(cfg.overrides["key_key.sprint"].value, "key.keyboard.v");
        assert!(cfg.overrides["key_key.sprint"].modified);
        assert_eq!(cfg.overrides["key_key.jei.showRecipe"].value, "key.keyboard.g");
        assert!(cfg.overrides["key_key.jei.showRecipe"].modified);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn legacy_1_12_2_lwjgl2_numeric_sync_and_explicit_unbind() {
        assert!(uses_lwjgl2("1.12.2"));
        assert!(uses_lwjgl2("1.8.9"));
        assert!(!uses_lwjgl2("1.13"));
        assert!(!uses_lwjgl2("1.21.4"));
        assert!(!uses_lwjgl2("26.1.2"));

        let tmp = std::env::temp_dir().join(format!("pizza-kb-112-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let opt = tmp.join("options.txt");
        // 19 = R, 29 = LControl in LWJGL 2
        fs::write(&opt, "key_key.sprint:29\nkey_key.mod.reload:19\n").unwrap();

        let target = InstanceSyncTarget {
            id: "inst-112".into(),
            name: "1.12.2 Forge".into(),
            version: "1.12.2".into(),
            loader: "forge".into(),
            game_dir: tmp.to_string_lossy().to_string(),
        };

        let mut cfg = KeybindConfig::default();
        let scanned = scan_mod_keys(&[target.clone()]);
        import_scanned_mod_keys(&mut cfg, &scanned);
        set_override(&mut cfg, "key_key.sprint", "key.keyboard.r", None, None, false);
        keep_only_for_key(&mut cfg, "key_key.sprint").unwrap();

        let out = sync_instance_options(&cfg, &target).unwrap();
        assert_eq!(out.applied, 2);
        let text = fs::read_to_string(&opt).unwrap();
        assert!(text.contains("key_key.sprint:19"));
        assert!(text.contains("key_key.mod.reload:0"));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn detects_renamed_mod_key_and_resolves_via_alias() {
        let tmp = std::env::temp_dir().join(format!("pizza-kb-mod-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let opt = tmp.join("options.txt");
        fs::write(&opt, "key_gui.xaero_zoom_in:key.keyboard.c\n").unwrap();

        let mut cfg = KeybindConfig::default();
        set_override(
            &mut cfg,
            "key_key.xaero_zoom_in",
            "key.keyboard.z",
            Some("Xaero · 小地图放大"),
            Some("Xaero"),
            true,
        );

        let target = InstanceSyncTarget {
            id: "inst-mod".into(),
            name: "整合包".into(),
            version: "1.21.1".into(),
            loader: "neoforge".into(),
            game_dir: tmp.to_string_lossy().to_string(),
        };

        let summary = sync_all_instances(&mut cfg, &[target.clone()]);
        assert_eq!(summary.issues_found, 1);
        assert_eq!(
            cfg.issues[0].candidate_key.as_deref(),
            Some("key_gui.xaero_zoom_in")
        );

        let issue_id = cfg.issues[0].id.clone();
        resolve_issue(&mut cfg, &issue_id, "alias").unwrap();
        assert!(cfg.issues.is_empty());

        // Next sync should apply `z` directly to `key_gui.xaero_zoom_in` via alias
        let out = sync_instance_options(&cfg, &target).unwrap();
        assert_eq!(out.applied, 1);
        let text = fs::read_to_string(&opt).unwrap();
        assert!(text.contains("key_gui.xaero_zoom_in:key.keyboard.z"));

        let _ = fs::remove_dir_all(&tmp);
    }
}
