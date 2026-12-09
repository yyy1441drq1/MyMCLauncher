use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::Path;

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeybindConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_true")]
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
            auto_unbind_conflicts: true,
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
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub label: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub source: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub is_mod: bool,
    /// When automatically unbound due to a conflict with another global keybind.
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
    pub source: String,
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

/// Derive a clean human label and source tag from a Mod `key_*` identifier in `options.txt`.
pub fn infer_mod_key_meta(key_id: &str) -> (String, String) {
    let raw = key_id.strip_prefix("key_").unwrap_or(key_id);
    let clean = raw
        .strip_prefix("key.")
        .or_else(|| raw.strip_prefix("gui."))
        .unwrap_or(raw);
    let parts: Vec<&str> = clean.split(['.', '_']).filter(|s| !s.is_empty()).collect();
    if parts.is_empty() {
        return (raw.to_string(), "Mod".to_string());
    }
    let src = parts[0];
    let source = match src.to_ascii_lowercase().as_str() {
        "jei" => "JEI".to_string(),
        "rei" => "REI".to_string(),
        "emi" => "EMI".to_string(),
        "xaero" => "Xaero".to_string(),
        "create" => "Create".to_string(),
        "jade" => "Jade".to_string(),
        "tacz" => "TaCZ".to_string(),
        "iris" => "Iris".to_string(),
        "sodium" => "Sodium".to_string(),
        "freecam" => "Freecam".to_string(),
        "litematica" => "Litematica".to_string(),
        "tweakeroo" => "Tweakeroo".to_string(),
        "minihud" => "MiniHUD".to_string(),
        "journeymap" => "JourneyMap".to_string(),
        "inventoryprofiles" | "ipn" => "IPN".to_string(),
        other => {
            let mut chars = other.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_ascii_uppercase(), chars.as_str()),
                None => "Mod".to_string(),
            }
        }
    };
    let rest = if parts.len() > 1 {
        parts[1..].join(" ")
    } else {
        clean.to_string()
    };
    let label = format!("{source} · {rest}");
    (label, source)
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
        if ignored_set.contains(key_id.as_str()) {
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

    // Auto-unbind all conflicting vanilla & Mod keys in options.txt
    if config.auto_unbind_conflicts && !claimed_values.is_empty() {
        let unbound_str = format_for_options("key.keyboard.unknown", legacy_lwjgl2);
        for (idx, line) in lines.iter_mut().enumerate() {
            let Some((k, v)) = line.split_once(':') else {
                continue;
            };
            if !k.starts_with("key_") || protected_keys.contains(k) {
                continue;
            }
            let norm_existing = normalize_options_value(v);
            if is_unbound_value(&norm_existing) {
                continue;
            }
            // Exact match (base + modifier), so Ctrl+R won't break plain R
            if claimed_values.contains(&norm_existing) {
                *line = format!("{k}:{unbound_str}");
                dirty = true;
                outcome.unbound_conflicts += 1;
                let _ = idx;
            }
        }

        // Pre-clear conflicting vanilla defaults that aren't yet present in options.txt (fresh instance)
        for def in VANILLA_KEYS {
            if protected_keys.contains(def.key_id) || key_index.contains_key(def.key_id) {
                continue;
            }
            if !is_unbound_value(def.default_value) && claimed_values.contains(def.default_value) {
                key_index.insert(def.key_id.to_string(), lines.len());
                lines.push(format!("{}:{unbound_str}", def.key_id));
                dirty = true;
                outcome.unbound_conflicts += 1;
            }
        }
    }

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

/// Scan `options.txt` across all instances and collect Mod-provided `key_*` entries for import.
pub fn scan_mod_keys(targets: &[InstanceSyncTarget]) -> Vec<ScannedModKey> {
    let mut found: BTreeMap<String, ScannedModKey> = BTreeMap::new();
    let mut seen_dirs: HashSet<String> = HashSet::new();

    for target in targets {
        let dir_key = target.game_dir.trim().replace('/', "\\").to_ascii_lowercase();
        if dir_key.is_empty() || !seen_dirs.insert(dir_key) {
            continue;
        }
        let options_path = Path::new(&target.game_dir).join("options.txt");
        let Ok(raw) = fs::read_to_string(&options_path) else {
            continue;
        };
        for line in raw.lines() {
            let Some((k, v)) = line.split_once(':') else {
                continue;
            };
            if !k.starts_with("key_") || is_vanilla_key(k) {
                continue;
            }
            if found.contains_key(k) {
                continue;
            }
            let (label, source) = infer_mod_key_meta(k);
            let value = normalize_options_value(v);
            found.insert(
                k.to_string(),
                ScannedModKey {
                    key_id: k.to_string(),
                    label,
                    source,
                    value,
                    instance_id: target.id.clone(),
                    instance_name: target.name.clone(),
                },
            );
        }
    }

    found.into_values().collect()
}

/// Apply a single keybind change inside `config.overrides`, automatically unbinding any
/// conflicting overrides (and conflicting vanilla defaults by inserting explicit `unknown` overrides)
/// when `auto_unbind_conflicts` is enabled. Returns display names of any auto-unbound entries.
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

    let existing_aliases = config
        .overrides
        .get(key_id)
        .map(|o| o.aliases.clone())
        .unwrap_or_default();
    let existing_label = config
        .overrides
        .get(key_id)
        .map(|o| o.label.clone())
        .unwrap_or_default();
    let existing_source = config
        .overrides
        .get(key_id)
        .map(|o| o.source.clone())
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

    config.overrides.insert(
        key_id.to_string(),
        KeybindOverride {
            value: norm.clone(),
            label: resolved_label.clone(),
            source: resolved_source,
            aliases: existing_aliases,
            is_mod,
            cleared_by: None,
        },
    );

    let mut cleared_names = Vec::new();
    if config.auto_unbind_conflicts && !is_unbound_value(&norm) {
        // 1. Unbind any OTHER existing override holding the exact same (key + modifier)
        let conflicting_ids: Vec<String> = config
            .overrides
            .iter()
            .filter(|(k, v)| k.as_str() != key_id && normalize_options_value(&v.value) == norm)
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
                entry.cleared_by = Some(resolved_label.clone());
                cleared_names.push(cname);
            }
        }

        // 2. Unbind any untouched vanilla key whose default collides with `norm`
        for def in VANILLA_KEYS {
            if def.key_id == key_id || config.overrides.contains_key(def.key_id) {
                continue;
            }
            if def.default_value == norm {
                config.overrides.insert(
                    def.key_id.to_string(),
                    KeybindOverride {
                        value: "key.keyboard.unknown".into(),
                        label: def.label.to_string(),
                        source: String::new(),
                        aliases: Vec::new(),
                        is_mod: false,
                        cleared_by: Some(resolved_label.clone()),
                    },
                );
                cleared_names.push(def.label.to_string());
            }
        }
    }

    cleared_names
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

    #[test]
    fn incremental_sync_and_modifier_safe_conflict_unbind() {
        let tmp = std::env::temp_dir().join(format!("pizza-kb-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let opt = tmp.join("options.txt");
        fs::write(
            &opt,
            "renderDistance:12\nkey_key.forward:key.keyboard.w\nkey_key.sprint:key.keyboard.left.control\nkey_key.jei.showRecipe:key.keyboard.r\nkey_key.ipn.sort:key.keyboard.r:CONTROL\n",
        )
        .unwrap();

        let mut cfg = KeybindConfig::default();
        set_override(&mut cfg, "key_key.sprint", "key.keyboard.r", None, None, false);

        let target = InstanceSyncTarget {
            id: "inst-1".into(),
            name: "1.21.4 Fabric".into(),
            version: "1.21.4".into(),
            loader: "fabric".into(),
            game_dir: tmp.to_string_lossy().to_string(),
        };

        let out = sync_instance_options(&cfg, &target).unwrap();
        assert_eq!(out.applied, 1);
        assert_eq!(out.unbound_conflicts, 1);

        let text = fs::read_to_string(&opt).unwrap();
        assert!(text.contains("renderDistance:12"));
        assert!(text.contains("key_key.forward:key.keyboard.w"));
        assert!(text.contains("key_key.sprint:key.keyboard.r"));
        // JEI plain R was automatically unbound
        assert!(text.contains("key_key.jei.showRecipe:key.keyboard.unknown"));
        // IPN Ctrl+R must NOT be unbound because modifier differs
        assert!(text.contains("key_key.ipn.sort:key.keyboard.r:CONTROL"));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn legacy_1_12_2_lwjgl2_numeric_sync_and_conflict_clear() {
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

        let mut cfg = KeybindConfig::default();
        set_override(&mut cfg, "key_key.sprint", "key.keyboard.r", None, None, false);

        let target = InstanceSyncTarget {
            id: "inst-112".into(),
            name: "1.12.2 Forge".into(),
            version: "1.12.2".into(),
            loader: "forge".into(),
            game_dir: tmp.to_string_lossy().to_string(),
        };

        let out = sync_instance_options(&cfg, &target).unwrap();
        assert_eq!(out.applied, 1);
        assert_eq!(out.unbound_conflicts, 1);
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
