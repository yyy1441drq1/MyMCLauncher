mod accounts;
mod content;
mod download;
mod game_dirs;
mod installer;
mod java;
mod jobs;
mod keybinds;
mod launch;
mod manifest;
mod nbt;
mod news;
mod pack_update;
mod sakura;
mod servers;
mod skins;
mod toolbox;
mod updater;
mod wallpaper;

use accounts::{Account, LoginStatusView, DEFAULT_MICROSOFT_CLIENT_ID};
use base64::Engine;
use game_dirs::{GameDirHint, GameDirSummary, RegisteredGameDir};
use installer::InstallSpec;
use jobs::JobManager;
use launch::{LaunchParams, RunningGames};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};

const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchSettings {
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_accent")]
    pub accent: String,
    #[serde(default = "default_background")]
    pub background: String,
    #[serde(default = "default_bg_motion")]
    pub bg_motion: String,
    #[serde(default = "default_nav_position")]
    pub nav_position: String,
    #[serde(default)]
    pub big_screen: bool,
    #[serde(default = "default_true")]
    pub wallpaper_pause_on_game: bool,
    #[serde(default)]
    pub onboarding_done: bool,
    #[serde(default)]
    pub last_seen_version: String,
    #[serde(default)]
    pub game_dir_hints_dismissed: bool,
    #[serde(default)]
    pub game_dirs: Vec<RegisteredGameDir>,
    #[serde(default)]
    pub home_title: String,
    #[serde(default = "default_source")]
    pub source: String,
    #[serde(default = "default_threads")]
    pub threads: u32,
    #[serde(default = "default_true")]
    pub check_updates: bool,
    #[serde(default)]
    pub update_feed: String,
    #[serde(default)]
    pub java: String,
    #[serde(default)]
    pub install_root: String,
    #[serde(default = "default_memory_mode")]
    pub memory_mode: String,
    #[serde(default = "default_memory")]
    pub memory: u32,
    #[serde(default = "default_window_mode")]
    pub window_mode: String,
    #[serde(default = "default_window_width")]
    pub window_width: u32,
    #[serde(default = "default_window_height")]
    pub window_height: u32,
    #[serde(default = "default_launch_visibility")]
    pub launch_visibility: String,
    #[serde(default = "default_isolation")]
    pub default_isolation: String,
    #[serde(default = "default_priority")]
    pub launch_priority: String,
    #[serde(default)]
    pub jvm: String,
    #[serde(default)]
    pub game_args: String,
    #[serde(default = "default_msa_client")]
    pub microsoft_client_id: String,
}

fn default_theme() -> String { "light".into() }
fn default_accent() -> String { "papaya".into() }
fn default_background() -> String { "glass".into() }
fn default_bg_motion() -> String { "drs".into() }
fn default_nav_position() -> String { "top".into() }
fn default_source() -> String { "official".into() }
fn default_threads() -> u32 { 64 }
fn default_true() -> bool { true }
fn default_memory_mode() -> String { "auto".into() }
fn default_memory() -> u32 { 4 }
fn default_window_mode() -> String { "default".into() }
fn default_window_width() -> u32 { 854 }
fn default_window_height() -> u32 { 480 }
fn default_launch_visibility() -> String { "keep".into() }
fn default_isolation() -> String { "all".into() }
fn default_priority() -> String { "normal".into() }
fn default_msa_client() -> String { DEFAULT_MICROSOFT_CLIENT_ID.into() }

impl Default for LaunchSettings {
    fn default() -> Self {
        Self {
            theme: default_theme(),
            accent: default_accent(),
            background: default_background(),
            bg_motion: default_bg_motion(),
            nav_position: default_nav_position(),
            big_screen: false,
            wallpaper_pause_on_game: true,
            onboarding_done: false,
            last_seen_version: String::new(),
            game_dir_hints_dismissed: false,
            game_dirs: Vec::new(),
            home_title: String::new(),
            source: default_source(),
            threads: default_threads(),
            check_updates: true,
            update_feed: String::new(),
            java: String::new(),
            install_root: String::new(),
            memory_mode: default_memory_mode(),
            memory: default_memory(),
            window_mode: default_window_mode(),
            window_width: default_window_width(),
            window_height: default_window_height(),
            launch_visibility: default_launch_visibility(),
            default_isolation: default_isolation(),
            launch_priority: default_priority(),
            jvm: String::new(),
            game_args: String::new(),
            microsoft_client_id: default_msa_client(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceRecord {
    pub id: String,
    pub name: String,
    pub version: String,
    pub loader: String,
    #[serde(default)]
    pub loader_version: String,
    #[serde(default)]
    pub version_id: String,
    #[serde(default)]
    pub directory: String,
    #[serde(default)]
    pub mc_root: String,
    #[serde(default)]
    pub java: Option<String>,
    #[serde(default)]
    pub memory: Option<u32>,
    #[serde(default)]
    pub isolation: Option<bool>,
    #[serde(default)]
    pub jvm: Option<String>,
    #[serde(default)]
    pub game_args: Option<String>,
    #[serde(default)]
    pub join_server: Option<String>,
    #[serde(default)]
    pub played: Option<String>,
    #[serde(default)]
    pub playtime_ms: u64,
    #[serde(default)]
    pub external: bool,
    #[serde(default)]
    pub dir_id: Option<String>,
    #[serde(default)]
    pub dir_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pack: Option<pack_update::PackOrigin>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pack_backup: Option<pack_update::PackBackupMeta>,
    #[serde(default)]
    pub pack_recovery_needed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ExternalOverride {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    java: Option<String>,
    #[serde(default)]
    memory: Option<u32>,
    #[serde(default)]
    isolation: Option<bool>,
    #[serde(default)]
    jvm: Option<String>,
    #[serde(default)]
    game_args: Option<String>,
    #[serde(default)]
    join_server: Option<String>,
    #[serde(default)]
    played: Option<String>,
    #[serde(default)]
    playtime_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct StoredState {
    #[serde(default)]
    settings: LaunchSettings,
    #[serde(default)]
    instances: Vec<InstanceRecord>,
    #[serde(default)]
    hidden_external: Vec<String>,
    #[serde(default)]
    external_settings: HashMap<String, ExternalOverride>,
    #[serde(default)]
    selected: Option<String>,
    #[serde(default)]
    accounts: Vec<Account>,
    #[serde(default)]
    account: Option<String>,
    #[serde(default)]
    skin_library: Vec<skins::SkinItem>,
    #[serde(default)]
    background_file: String,
    #[serde(default)]
    big_screen_wallpaper_id: String,
    #[serde(default)]
    big_screen_local_wallpapers: Vec<wallpaper::LocalWallpaperEntry>,
    #[serde(default)]
    big_screen_wallpaper_settings: HashMap<String, serde_json::Map<String, Value>>,
    #[serde(default)]
    keybinds: keybinds::KeybindConfig,
    #[serde(default)]
    daily_playtime: HashMap<String, u64>,
}

struct ActiveLogin {
    view: LoginStatusView,
    link: String,
    abort: Option<tokio::task::AbortHandle>,
}

struct AppState {
    data_root: PathBuf,
    state_file: PathBuf,
    stored: StoredState,
    game_dir_summaries: Vec<GameDirSummary>,
    external_instances: Vec<InstanceRecord>,
    game_dir_hints: Vec<GameDirHint>,
    play_started_at: HashMap<String, u64>,
    active_login: Option<ActiveLogin>,
    optifine_file: Option<PathBuf>,
    local_pack_previews: HashMap<String, PathBuf>,
    pack_updates: HashMap<String, pack_update::PackUpdateHint>,
    sequence: u64,
}

impl AppState {
    fn load() -> Self {
        let (data_root, migrated_from) = resolve_data_root_with_migration();
        let _ = fs::create_dir_all(&data_root);
        let state_file = data_root.join("launcher.json");
        let mut stored = fs::read_to_string(&state_file)
            .ok()
            .and_then(|raw| serde_json::from_str::<StoredState>(&raw).ok())
            .unwrap_or_default();
        let mut state_dirty = migrated_from
            .as_deref()
            .map(|old_root| rewrite_migrated_state(&mut stored, old_root, &data_root))
            .unwrap_or(false);

        // Fallback when %APPDATA%\Pizza Launcher already existed AND an EXE-sibling `MC Launcher\`
        // from v0.5.x is still sitting beside the executable (e.g. Desktop\MC Launcher):
        // safely merge any unrecorded data and archive the legacy folder into migrated-backup\.
        if migrated_from.is_none() && std::env::var("MC_LAUNCHER_DATA").map(|v| v.trim().is_empty()).unwrap_or(true) {
            if let Some(exe_dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(PathBuf::from)) {
                let portable_active = exe_dir.join("portable.txt").exists()
                    || exe_dir.join("Pizza Launcher").join("launcher.json").exists();
                let sibling_legacy = exe_dir.join("MC Launcher");
                if !portable_active
                    && sibling_legacy != data_root
                    && sibling_legacy.join("launcher.json").exists()
                {
                    if merge_and_archive_legacy_sibling(&sibling_legacy, &data_root, &mut stored) {
                        state_dirty = true;
                    }
                }
            }
        }

        let mut s = Self {
            data_root,
            state_file,
            stored,
            game_dir_summaries: Vec::new(),
            external_instances: Vec::new(),
            game_dir_hints: Vec::new(),
            play_started_at: HashMap::new(),
            active_login: None,
            optifine_file: None,
            local_pack_previews: HashMap::new(),
            pack_updates: HashMap::new(),
            sequence: 1,
        };
        if state_dirty {
            let _ = s.save();
        }
        s.rescan_game_dirs();
        // NOTE: detect_known_game_dirs() runs asynchronously after window startup in run()
        // so reg.exe / .lnk / 15-folder scanning never delays cold-start window creation.
        s
    }

    fn save(&self) -> Result<(), String> {
        fs::create_dir_all(&self.data_root).map_err(|e| e.to_string())?;
        let tmp = self.data_root.join("launcher.json.tmp");
        let text = serde_json::to_string_pretty(&self.stored).map_err(|e| e.to_string())?;
        fs::write(&tmp, text).map_err(|e| e.to_string())?;
        fs::rename(&tmp, &self.state_file).map_err(|e| e.to_string())?;
        Ok(())
    }

    fn rescan_game_dirs(&mut self) {
        let hidden: HashSet<&str> = self
            .stored
            .hidden_external
            .iter()
            .map(String::as_str)
            .collect();
        let mut summaries = Vec::new();
        let mut ext_instances = Vec::new();

        for reg in &self.stored.settings.game_dirs {
            let folder = PathBuf::from(&reg.path);
            if !folder.is_dir() {
                summaries.push(GameDirSummary {
                    id: reg.id.clone(),
                    path: reg.path.clone(),
                    label: reg.label.clone(),
                    error: Some("目录不存在或无法访问".into()),
                    kind: "empty".into(),
                    shared: false,
                    count: 0,
                    roots: 0,
                });
                continue;
            }
            if let Some(detected) = game_dirs::detect_game_dir(&folder) {
                let mut total_count = 0usize;
                for root in &detected.roots {
                    let scanned = game_dirs::scan_root(root);
                    total_count += scanned.len();
                    for item in scanned {
                        let id = format!(
                            "ext-{}-{}",
                            reg.id,
                            &game_dirs::dir_id_for(&format!("{}/{}", item.root_dir, item.version_id))[3..]
                        );
                        if hidden.contains(id.as_str()) {
                            continue;
                        }
                        let ov = self.stored.external_settings.get(&id);
                        let effective_iso = ov.and_then(|o| o.isolation).unwrap_or(item.isolated);
                        let effective_dir = launch::resolve_effective_game_dir(
                            Path::new(&item.root_dir),
                            &item.version_id,
                            Path::new(&item.game_dir),
                            effective_iso,
                            false,
                        )
                        .to_string_lossy()
                        .to_string();
                        ext_instances.push(InstanceRecord {
                            id: id.clone(),
                            name: ov.and_then(|o| o.name.clone()).unwrap_or(item.name),
                            version: item.version,
                            loader: item.loader,
                            loader_version: item.loader_version,
                            version_id: item.version_id,
                            directory: effective_dir,
                            mc_root: item.root_dir,
                            java: ov.and_then(|o| o.java.clone()),
                            memory: ov.and_then(|o| o.memory),
                            isolation: Some(effective_iso),
                            jvm: ov.and_then(|o| o.jvm.clone()),
                            game_args: ov.and_then(|o| o.game_args.clone()),
                            join_server: ov.and_then(|o| o.join_server.clone()),
                            played: ov.and_then(|o| o.played.clone()),
                            playtime_ms: ov.map(|o| o.playtime_ms).unwrap_or(0),
                            external: true,
                            dir_id: Some(reg.id.clone()),
                            dir_label: Some(reg.label.clone()),
                            pack: None,
                            pack_backup: None,
                            pack_recovery_needed: false,
                        });
                    }
                }
                summaries.push(GameDirSummary {
                    id: reg.id.clone(),
                    path: reg.path.clone(),
                    label: reg.label.clone(),
                    error: None,
                    kind: detected.kind.into(),
                    shared: game_dirs::root_uses_shared_data(&folder),
                    count: total_count,
                    roots: detected.roots.len(),
                });
            } else {
                summaries.push(GameDirSummary {
                    id: reg.id.clone(),
                    path: reg.path.clone(),
                    label: reg.label.clone(),
                    error: None,
                    kind: "empty".into(),
                    shared: false,
                    count: 0,
                    roots: 0,
                });
            }
        }

        self.game_dir_summaries = summaries;
        self.external_instances = ext_instances;
        if self.stored.selected.is_none() {
            self.stored.selected = self
                .stored
                .instances
                .first()
                .or_else(|| self.external_instances.first())
                .map(|i| i.id.clone());
        }
    }

    fn all_instances(&self) -> Vec<InstanceRecord> {
        let mut all = self.stored.instances.clone();
        all.extend(self.external_instances.iter().cloned());
        all
    }

    fn find_instance(&self, id: &str) -> Option<InstanceRecord> {
        self.all_instances().into_iter().find(|i| i.id == id)
    }

    fn snapshot(
        &self,
        maximized: bool,
        running: &RunningGames,
        job_mgr: Option<&JobManager>,
        app_upd: Option<&updater::AppUpdater>,
    ) -> Value {
        let instances_json: Vec<Value> = self
            .all_instances()
            .into_iter()
            .map(|inst| {
                let is_running = running.is_running(&inst.id);
                let started = self.play_started_at.get(&inst.id).copied();
                let mut val = serde_json::to_value(&inst).unwrap_or(json!({}));
                if let Some(obj) = val.as_object_mut() {
                    obj.insert("running".into(), json!(is_running));
                    obj.insert("playStartedAt".into(), json!(started));
                    if let Some(upd) = self.pack_updates.get(&inst.id) {
                        obj.insert("packUpdate".into(), json!(upd));
                    }
                }
                val
            })
            .collect();

        // Never expose DPAPI secret ciphertext to WebView frontend
        let public_accounts: Vec<Value> = self
            .stored
            .accounts
            .iter()
            .map(|a| {
                let mut c = a.clone();
                c.secret = None;
                serde_json::to_value(c).unwrap_or(json!({}))
            })
            .collect();

        let hints = if self.stored.settings.game_dir_hints_dismissed {
            Vec::new()
        } else {
            self.game_dir_hints.clone()
        };

        let (jobs_list, paused) = job_mgr.map(|m| m.snapshot()).unwrap_or_default();
        let update_info = app_upd
            .map(|u| u.snapshot())
            .unwrap_or_else(|| updater::UpdateSnapshot::idle(APP_VERSION));

        json!({
            "instances": instances_json,
            "gameDirs": self.game_dir_summaries,
            "gameDirHints": hints,
            "selected": self.stored.selected,
            "accounts": public_accounts,
            "account": self.stored.account,
            "settings": self.stored.settings,
            "keybinds": self.stored.keybinds,
            "dailyPlaytime": self.stored.daily_playtime,
            "jobs": jobs_list,
            "paused": paused,
            "sequence": self.sequence,
            "launching": !self.play_started_at.is_empty(),
            "version": APP_VERSION,
            "windowMaximized": maximized,
            "updateInfo": update_info,
            "login": self.active_login.as_ref().map(|l| &l.view),
        })
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn is_dir_empty(path: &Path) -> bool {
    match fs::read_dir(path) {
        Ok(mut entries) => entries.next().is_none(),
        Err(_) => false,
    }
}

fn try_rename_data_dir(from: &Path, to: &Path) -> bool {
    if from == to {
        return false;
    }
    if to.exists() {
        if to.join("launcher.json").exists() || !is_dir_empty(to) {
            return false;
        }
        let _ = fs::remove_dir(to);
    }
    if let Some(parent) = to.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::rename(from, to).is_ok()
}

fn resolve_data_root_for(exe_dir: Option<&Path>, app_data: &Path) -> (PathBuf, Option<PathBuf>) {
    // Opt-in portable mode: only use a sibling folder next to the EXE when `portable.txt`
    // or an existing `Pizza Launcher/launcher.json` is present there.
    if let Some(exe_dir) = exe_dir {
        let portable_marker = exe_dir.join("portable.txt");
        let sibling_pizza = exe_dir.join("Pizza Launcher");
        let sibling_legacy = exe_dir.join("MC Launcher");
        if portable_marker.exists() || sibling_pizza.join("launcher.json").exists() {
            let probe = exe_dir.join(format!(".pizza-wcheck-{}", std::process::id()));
            if fs::write(&probe, b"").is_ok() {
                let _ = fs::remove_file(&probe);
                if portable_marker.exists()
                    && !sibling_pizza.join("launcher.json").exists()
                    && sibling_legacy.join("launcher.json").exists()
                {
                    if try_rename_data_dir(&sibling_legacy, &sibling_pizza) {
                        return (sibling_pizza, Some(sibling_legacy));
                    }
                    return (sibling_legacy, None);
                }
                return (sibling_pizza, None);
            }
        }
    }

    let primary = app_data.join("Pizza Launcher");
    let legacy_appdata = app_data.join("MC Launcher");

    if !primary.join("launcher.json").exists() {
        if legacy_appdata.join("launcher.json").exists() {
            if try_rename_data_dir(&legacy_appdata, &primary) {
                return (primary, Some(legacy_appdata));
            }
            return (legacy_appdata, None);
        }

        // Legacy v0.5.x created `MC Launcher/` beside the EXE (e.g. Desktop\MC Launcher).
        // Move it into %APPDATA%\Pizza Launcher when on the same drive (instant O(1) NTFS move).
        // If on a different drive (e.g. D:\Games\MC Launcher), rename in place to `Pizza Launcher`
        // so large Minecraft files stay on that drive instead of filling up C:.
        if let Some(exe_dir) = exe_dir {
            let sibling_legacy = exe_dir.join("MC Launcher");
            let sibling_pizza = exe_dir.join("Pizza Launcher");
            if sibling_legacy.join("launcher.json").exists() {
                if try_rename_data_dir(&sibling_legacy, &primary) {
                    return (primary, Some(sibling_legacy));
                }
                if try_rename_data_dir(&sibling_legacy, &sibling_pizza) {
                    return (sibling_pizza, Some(sibling_legacy));
                }
                return (sibling_legacy, None);
            }
        }
    }

    (primary, None)
}

fn resolve_data_root() -> PathBuf {
    resolve_data_root_with_migration().0
}

fn resolve_data_root_with_migration() -> (PathBuf, Option<PathBuf>) {
    if let Ok(override_dir) = std::env::var("MC_LAUNCHER_DATA") {
        let trimmed = override_dir.trim();
        if !trimmed.is_empty() {
            return (PathBuf::from(trimmed), None);
        }
    }
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(PathBuf::from));
    let app_data = std::env::var("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir());
    resolve_data_root_for(exe_dir.as_deref(), &app_data)
}

fn rewrite_path_prefix(raw: &str, old_root: &Path, new_root: &Path) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let norm_raw = trimmed.replace('/', "\\");
    let norm_old = old_root
        .to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_string();
    if norm_old.is_empty() {
        return None;
    }
    let raw_lower = norm_raw.to_lowercase();
    let old_lower = norm_old.to_lowercase();
    if raw_lower == old_lower {
        return Some(new_root.to_string_lossy().to_string());
    }
    let old_prefix = format!("{old_lower}\\");
    if raw_lower.starts_with(&old_prefix) {
        let rel = &norm_raw[norm_old.len() + 1..];
        return Some(new_root.join(rel).to_string_lossy().to_string());
    }
    None
}

fn rewrite_migrated_state(stored: &mut StoredState, old_root: &Path, new_root: &Path) -> bool {
    let mut changed = false;
    let mut rewrite_str = |field: &mut String| {
        if let Some(updated) = rewrite_path_prefix(field, old_root, new_root) {
            *field = updated;
            changed = true;
        }
    };
    rewrite_str(&mut stored.settings.install_root);
    rewrite_str(&mut stored.settings.java);
    rewrite_str(&mut stored.background_file);
    for dir in &mut stored.settings.game_dirs {
        rewrite_str(&mut dir.path);
    }
    for inst in &mut stored.instances {
        rewrite_str(&mut inst.directory);
        rewrite_str(&mut inst.mc_root);
        if let Some(ref mut java) = inst.java {
            rewrite_str(java);
        }
        if let Some(ref mut backup) = inst.pack_backup {
            rewrite_str(&mut backup.dir);
        }
    }
    changed
}

/// Safely merge non-duplicate data from an EXE-sibling legacy `MC Launcher/` folder into an
/// already-initialized `%APPDATA%\Pizza Launcher/` root, move non-conflicting user subdirectories,
/// and archive the leftover legacy folder under `primary/migrated-backup/` so the desktop stays clean.
fn merge_and_archive_legacy_sibling(
    sibling_legacy: &Path,
    primary: &Path,
    stored: &mut StoredState,
) -> bool {
    let mut changed = false;
    let legacy_json = sibling_legacy.join("launcher.json");
    if let Ok(raw) = fs::read_to_string(&legacy_json) {
        if let Ok(mut legacy) = serde_json::from_str::<StoredState>(&raw) {
            rewrite_migrated_state(&mut legacy, sibling_legacy, primary);

            // Merge accounts not already present
            for acc in legacy.accounts {
                let exists = stored.accounts.iter().any(|a| {
                    a.id == acc.id
                        || (!acc.profile_id.is_empty() && a.profile_id.eq_ignore_ascii_case(&acc.profile_id) && a.account_type == acc.account_type)
                        || (a.account_type == acc.account_type && a.name.eq_ignore_ascii_case(&acc.name))
                });
                if !exists {
                    stored.accounts.push(acc);
                    changed = true;
                }
            }
            if stored.account.is_none() {
                stored.account = legacy.account.or_else(|| stored.accounts.first().map(|a| a.id.clone()));
                if stored.account.is_some() {
                    changed = true;
                }
            }

            // Merge registered game directories
            let norm_key = |p: &str| p.trim().replace('/', "\\").trim_end_matches('\\').to_lowercase();
            for dir in legacy.settings.game_dirs {
                let key = norm_key(&dir.path);
                if !key.is_empty()
                    && !stored.settings.game_dirs.iter().any(|d| norm_key(&d.path) == key)
                {
                    stored.settings.game_dirs.push(dir);
                    changed = true;
                }
            }

            // Merge managed instances
            for inst in legacy.instances {
                if !stored.instances.iter().any(|i| i.id == inst.id) {
                    stored.instances.push(inst);
                    changed = true;
                }
            }

            // Merge external overrides without clobbering existing ones
            for (k, v) in legacy.external_settings {
                if !stored.external_settings.contains_key(&k) {
                    stored.external_settings.insert(k, v);
                    changed = true;
                }
            }

            // Merge saved skins
            for skin in legacy.skin_library {
                if !stored.skin_library.iter().any(|s| s.id == skin.id) {
                    stored.skin_library.push(skin);
                    changed = true;
                }
            }
        }
    }

    // Move non-conflicting user data subdirectories into primary before archiving the legacy folder
    for sub in ["instances", "runtime", "java", "skins", "backups"] {
        let src = sibling_legacy.join(sub);
        let dst = primary.join(sub);
        if src.is_dir() && !dst.exists() {
            let _ = fs::rename(&src, &dst);
        }
    }

    // Archive leftover sibling legacy folder under primary/migrated-backup/ (instant NTFS move on same drive)
    let backup_parent = primary.join("migrated-backup");
    if fs::create_dir_all(&backup_parent).is_ok() {
        let mut archive_dst = backup_parent.join("MC Launcher");
        if archive_dst.exists() {
            archive_dst = backup_parent.join(format!("MC Launcher-{}", now_ms()));
        }
        let _ = fs::rename(sibling_legacy, &archive_dst);
    }

    changed
}

fn parse_u64_value(value: &Value) -> Option<u64> {
    value
        .as_u64()
        .or_else(|| value.as_f64().filter(|n| n.is_finite() && *n >= 0.0).map(|n| n.round() as u64))
        .or_else(|| value.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
}

fn effective_update_feed(stored: &str) -> String {
    std::env::var("PIZZA_UPDATE_FEED")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| stored.to_string())
}

fn is_hex_color(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit())
}

fn apply_setting(settings: &mut LaunchSettings, key: &str, value: &Value) -> Result<(), String> {
    let as_str = || value.as_str().unwrap_or("").trim().to_string();
    match key {
        "theme" => {
            let v = as_str();
            if matches!(v.as_str(), "light" | "dark" | "system") {
                settings.theme = v;
            } else {
                return Err("无效的主题选项".into());
            }
        }
        "accent" => {
            let v = as_str();
            if matches!(v.as_str(), "papaya" | "blue" | "green" | "pink" | "orange" | "gray") || is_hex_color(&v) {
                settings.accent = v.to_lowercase();
            } else {
                return Err("无效的强调色".into());
            }
        }
        "background" => {
            let v = as_str();
            if matches!(v.as_str(), "glass" | "solid" | "image") {
                settings.background = v;
            } else {
                return Err("无效的背景类型".into());
            }
        }
        "bgMotion" => {
            let v = as_str();
            if matches!(v.as_str(), "drs" | "matrix" | "aero" | "dual" | "warp" | "static") {
                settings.bg_motion = v;
            } else {
                return Err("无效的点阵动效".into());
            }
        }
        "navPosition" => {
            let v = as_str();
            if matches!(v.as_str(), "top" | "bottom") {
                settings.nav_position = v;
            } else {
                return Err("无效的导航栏位置".into());
            }
        }
        "bigScreen" => settings.big_screen = value.as_bool().unwrap_or(false),
        "wallpaperPauseOnGame" => settings.wallpaper_pause_on_game = value.as_bool().unwrap_or(true),
        "onboardingDone" => settings.onboarding_done = value.as_bool().unwrap_or(false),
        "lastSeenVersion" => settings.last_seen_version = as_str().chars().take(32).collect(),
        "source" => {
            let v = as_str();
            if matches!(v.as_str(), "official" | "mirror") {
                settings.source = v;
            } else {
                return Err("无效的下载源".into());
            }
        }
        "threads" => {
            let n = parse_u64_value(value).ok_or("线程数格式无效")?;
            if !(1..=64).contains(&n) {
                return Err("线程数需在 1–64 之间".into());
            }
            settings.threads = n as u32;
        }
        "checkUpdates" => settings.check_updates = value.as_bool().unwrap_or(true),
        "homeTitle" => settings.home_title = as_str().chars().take(60).collect(),
        "updateFeed" => settings.update_feed = as_str().chars().take(300).collect(),
        "memoryMode" => {
            let v = as_str();
            if matches!(v.as_str(), "auto" | "manual") {
                settings.memory_mode = v;
            }
        }
        "memory" => {
            let n = parse_u64_value(value).ok_or("内存数值无效")?;
            if !(1..=128).contains(&n) {
                return Err("内存范围无效".into());
            }
            settings.memory = n as u32;
        }
        "windowMode" => {
            let v = as_str();
            if matches!(v.as_str(), "default" | "custom" | "launcher" | "fullscreen") {
                settings.window_mode = v;
            }
        }
        "windowWidth" => {
            let n = parse_u64_value(value).ok_or("窗口宽度无效")?;
            if !(100..=8192).contains(&n) {
                return Err("窗口宽度需在 100–8192 之间".into());
            }
            settings.window_width = n as u32;
        }
        "windowHeight" => {
            let n = parse_u64_value(value).ok_or("窗口高度无效")?;
            if !(100..=8192).contains(&n) {
                return Err("窗口高度需在 100–8192 之间".into());
            }
            settings.window_height = n as u32;
        }
        "launchVisibility" => {
            let v = as_str();
            if matches!(v.as_str(), "keep" | "minimize" | "hide") {
                settings.launch_visibility = v;
            }
        }
        "defaultIsolation" => {
            let v = as_str();
            if matches!(v.as_str(), "all" | "modded" | "preview" | "modded-preview" | "shared") {
                settings.default_isolation = v;
            }
        }
        "launchPriority" => {
            let v = as_str();
            if matches!(v.as_str(), "low" | "normal" | "high") {
                settings.launch_priority = v;
            }
        }
        "jvm" => settings.jvm = as_str().chars().take(2000).collect(),
        "gameArgs" => settings.game_args = as_str().chars().take(2000).collect(),
        "java" => {
            let v = as_str();
            if !v.is_empty() {
                java::java_info(Path::new(&v))?;
            }
            settings.java = v;
        }
        "installRoot" => settings.install_root = as_str(),
        _ => return Err(format!("暂不支持设置项：{key}")),
    }
    Ok(())
}

fn read_background_data_url(path_str: &str) -> String {
    if path_str.is_empty() {
        return String::new();
    }
    let path = Path::new(path_str);
    let Ok(bytes) = fs::read(path) else {
        return String::new();
    };
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "image/png",
    };
    format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

fn account_needs_microsoft_skin_sync(
    acc: &accounts::Account,
    skin_library: &[skins::SkinItem],
    data_root: &Path,
) -> Option<(String, String, String)> {
    if acc.account_type != "microsoft" {
        return None;
    }
    let skin_url = acc.skin.as_deref()?.trim();
    if skin_url.is_empty() {
        return None;
    }
    if let Some(local_id) = acc
        .local_skin
        .as_ref()
        .and_then(|s| s.get("id"))
        .and_then(|v| v.as_str())
    {
        if skin_library.iter().any(|e| e.id == local_id)
            && skins::read_local_skin(data_root, local_id).is_ok()
        {
            return None;
        }
    }
    let model = acc
        .skin_model
        .as_deref()
        .unwrap_or("classic")
        .to_string();
    Some((skin_url.to_string(), acc.name.clone(), model))
}

fn attach_synced_microsoft_skin(
    stored: &mut StoredState,
    account_id: &str,
    item: &skins::SkinItem,
) -> bool {
    let mut changed = false;
    if !stored.skin_library.iter().any(|e| e.id == item.id) {
        stored.skin_library.insert(0, item.clone());
        changed = true;
    }
    if let Some(a) = stored.accounts.iter_mut().find(|a| a.id == account_id) {
        let has_valid_local = a
            .local_skin
            .as_ref()
            .and_then(|s| s.get("id"))
            .and_then(|v| v.as_str())
            .map(|sid| stored.skin_library.iter().any(|e| e.id == sid))
            .unwrap_or(false);
        if !has_valid_local {
            a.local_skin = Some(json!({ "id": item.id, "model": item.model }));
            a.skin_model = Some(item.model.clone());
            changed = true;
        }
    }
    changed
}

async fn sync_microsoft_account_skin(
    app: &AppHandle,
    state_arc: &Arc<Mutex<AppState>>,
    running: &Arc<RunningGames>,
    account_id: &str,
) -> bool {
    let pending = {
        let Ok(g) = state_arc.lock() else {
            return false;
        };
        let Some(acc) = g.stored.accounts.iter().find(|a| a.id == account_id) else {
            return false;
        };
        account_needs_microsoft_skin_sync(acc, &g.stored.skin_library, &g.data_root)
            .map(|(url, name, model)| (url, name, model, g.data_root.clone()))
    };
    let Some((skin_url, name, model, data_root)) = pending else {
        return false;
    };

    let req = json!({
        "source": "microsoft",
        "url": skin_url,
        "name": name,
        "model": model,
    });
    let Ok((bytes, _height, _name_hint, normalized_model)) = skins::fetch_remote_skin(&req).await else {
        return false;
    };
    let Ok(item) = skins::save_skin_bytes(&data_root, &bytes, &name, &normalized_model, "microsoft")
    else {
        return false;
    };

    let changed = {
        let Ok(mut g) = state_arc.lock() else {
            return false;
        };
        let updated = attach_synced_microsoft_skin(&mut g.stored, account_id, &item);
        if updated {
            g.sequence += 1;
            let _ = g.save();
        }
        updated
    };
    if changed {
        push_snapshot(app, state_arc, running);
    }
    changed
}

fn push_snapshot(app: &AppHandle, state_arc: &Arc<Mutex<AppState>>, running: &Arc<RunningGames>) -> Value {
    let is_max = app
        .get_webview_window("main")
        .and_then(|w| w.is_maximized().ok())
        .unwrap_or(false);
    let jobs_state = app.try_state::<JobManager>();
    let upd_state = app.try_state::<updater::AppUpdater>();
    let snap = state_arc
        .lock()
        .map(|g| g.snapshot(is_max, running, jobs_state.as_deref(), upd_state.as_deref()))
        .unwrap_or(json!({}));
    let _ = app.emit("launcher:state", snap.clone());
    snap
}

fn list_worlds_in_dir(game_dir: &Path) -> Vec<Value> {
    let saves = game_dir.join("saves");
    let Ok(entries) = fs::read_dir(&saves) else {
        return Vec::new();
    };
    let mut rows: Vec<(u64, String)> = Vec::new();
    for entry in entries.flatten() {
        if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let level = entry.path().join("level.dat");
        if let Ok(meta) = fs::metadata(&level) {
            if meta.is_file() {
                let mtime = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                rows.push((mtime, entry.file_name().to_string_lossy().to_string()));
            }
        }
    }
    rows.sort_by(|a, b| b.0.cmp(&a.0));
    rows.into_iter()
        .map(|(_, id)| json!({ "id": id, "name": id }))
        .collect()
}

#[tauri::command]
async fn launcher_call(
    app: AppHandle,
    state_arc: State<'_, Arc<Mutex<AppState>>>,
    running: State<'_, Arc<RunningGames>>,
    action: String,
    payload: Option<Value>,
) -> Result<Value, String> {
    let data = payload.unwrap_or(Value::Null);
    let win = app.get_webview_window("main");
    let is_max = win.as_ref().and_then(|w| w.is_maximized().ok()).unwrap_or(false);
    let state_arc = Arc::clone(&state_arc);
    let running = Arc::clone(&running);

    match action.as_str() {
        "state" => {
            let jobs_state = app.try_state::<JobManager>();
            let upd_state = app.try_state::<updater::AppUpdater>();
            let guard = state_arc.lock().map_err(|_| "状态锁异常")?;
            Ok(guard.snapshot(is_max, &running, jobs_state.as_deref(), upd_state.as_deref()))
        }
        "settings" => {
            let key = data.get("key").and_then(|v| v.as_str()).ok_or("缺少设置键名")?;
            let value = data.get("value").cloned().unwrap_or(Value::Null);
            let reset_upd = {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                let old_feed = guard.stored.settings.update_feed.clone();
                apply_setting(&mut guard.stored.settings, key, &value)?;
                let changed_feed = key == "updateFeed" && guard.stored.settings.update_feed != old_feed;
                guard.sequence += 1;
                guard.save()?;
                changed_feed
            };
            if reset_upd {
                if let Some(upd) = app.try_state::<updater::AppUpdater>() {
                    upd.reset_for_feed_change();
                }
            }
            Ok(push_snapshot(&app, &state_arc, &running))
        }
        "resetSettings" => {
            {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                let kept_onboarding = guard.stored.settings.onboarding_done;
                let kept_seen_ver = guard.stored.settings.last_seen_version.clone();
                let kept_dirs = guard.stored.settings.game_dirs.clone();
                guard.stored.settings = LaunchSettings::default();
                guard.stored.settings.onboarding_done = kept_onboarding;
                guard.stored.settings.last_seen_version = kept_seen_ver;
                guard.stored.settings.game_dirs = kept_dirs;
                guard.sequence += 1;
                guard.save()?;
            }
            Ok(push_snapshot(&app, &state_arc, &running))
        }
        "windowReady" => {
            if let Some(w) = win.as_ref() {
                let _ = w.show();
                let _ = w.set_focus();
            }
            Ok(json!({ "ok": true }))
        }
        "windowStartResize" => {
            let dir = data
                .get("direction")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if !dir.is_empty() {
                if let Some(w) = win.as_ref() {
                    if let Ok(hwnd) = w.hwnd() {
                        let we_stage =
                            Arc::clone(app.state::<Arc<wallpaper::WeStageController>>().inner());
                        wallpaper::start_window_resize(hwnd.0 as isize, dir, we_stage);
                    }
                }
            }
            Ok(json!({ "ok": true }))
        }
        "windowStartDrag" => {
            if let Some(w) = win.as_ref() {
                if let Ok(hwnd) = w.hwnd() {
                    let we_stage =
                        Arc::clone(app.state::<Arc<wallpaper::WeStageController>>().inner());
                    wallpaper::start_window_drag(hwnd.0 as isize, we_stage);
                }
            }
            Ok(json!({ "ok": true }))
        }
        "windowControl" => {
            let cmd = data.get("command").and_then(|v| v.as_str()).unwrap_or("");
            if let Some(w) = win.as_ref() {
                match cmd {
                    "minimize" => { let _ = w.minimize(); }
                    "toggle-maximize" => {
                        if w.is_maximized().unwrap_or(false) {
                            let _ = w.unmaximize();
                        } else {
                            let _ = w.maximize();
                        }
                    }
                    "close" => { let _ = w.close(); }
                    _ => {}
                }
            }
            {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                guard.sequence += 1;
            }
            Ok(push_snapshot(&app, &state_arc, &running))
        }

        // ==================== EXTERNAL GAME DIRS ====================
        "detectGameDirs" => {
            let existing = state_arc
                .lock()
                .map_err(|_| "状态锁异常")?
                .stored
                .settings
                .game_dirs
                .clone();
            let hints = tokio::task::spawn_blocking(move || game_dirs::detect_known_game_dirs(&existing))
                .await
                .map_err(|e| e.to_string())?;
            {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                guard.game_dir_hints = hints.clone();
                guard.sequence += 1;
            }
            push_snapshot(&app, &state_arc, &running);
            Ok(serde_json::to_value(hints).unwrap_or(json!([])))
        }
        "mountGameDirs" => {
            let items: Vec<GameDirHint> = data
                .get("items")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            let summaries = {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                let mut existing_keys: HashSet<String> = guard
                    .stored
                    .settings
                    .game_dirs
                    .iter()
                    .map(|d| game_dirs::path_key(&d.path))
                    .collect();
                for item in items {
                    let p = PathBuf::from(&item.path);
                    if game_dirs::detect_game_dir(&p).is_none() {
                        continue;
                    }
                    let key = game_dirs::path_key(&item.path);
                    if existing_keys.insert(key) {
                        let fallback_label = p
                            .file_name()
                            .map(|n| n.to_string_lossy().to_string())
                            .unwrap_or_else(|| item.path.clone());
                        let label_src = if item.label.trim().is_empty() {
                            fallback_label
                        } else {
                            item.label
                        };
                        guard.stored.settings.game_dirs.push(RegisteredGameDir {
                            id: game_dirs::dir_id_for(&item.path),
                            path: item.path,
                            label: label_src.chars().take(40).collect(),
                            added_at: chrono::Utc::now().to_rfc3339(),
                        });
                    }
                }
                guard.rescan_game_dirs();
                guard.game_dir_hints =
                    game_dirs::detect_known_game_dirs(&guard.stored.settings.game_dirs);
                guard.sequence += 1;
                guard.save()?;
                guard.game_dir_summaries.clone()
            };
            push_snapshot(&app, &state_arc, &running);
            Ok(serde_json::to_value(summaries).unwrap_or(json!([])))
        }
        "addGameDir" => {
            let picked = tokio::task::spawn_blocking(|| {
                rfd::FileDialog::new().set_title("选择游戏目录").pick_folder()
            })
            .await
            .map_err(|e| e.to_string())?;
            let Some(folder) = picked else {
                return Ok(Value::Null);
            };
            if game_dirs::detect_game_dir(&folder).is_none() {
                return Err("这个文件夹里没有 versions 目录，不是 Minecraft 游戏目录".into());
            }
            let folder_str = folder.to_string_lossy().to_string();
            let key = game_dirs::path_key(&folder_str);
            let added_summary = {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                if guard
                    .stored
                    .settings
                    .game_dirs
                    .iter()
                    .any(|d| game_dirs::path_key(&d.path) == key)
                {
                    return Err("该游戏目录已添加".into());
                }
                let id = game_dirs::dir_id_for(&folder_str);
                let label = folder
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| folder_str.clone())
                    .chars()
                    .take(40)
                    .collect();
                guard.stored.settings.game_dirs.push(RegisteredGameDir {
                    id: id.clone(),
                    path: folder_str,
                    label,
                    added_at: chrono::Utc::now().to_rfc3339(),
                });
                guard.rescan_game_dirs();
                guard.game_dir_hints =
                    game_dirs::detect_known_game_dirs(&guard.stored.settings.game_dirs);
                guard.sequence += 1;
                guard.save()?;
                guard.game_dir_summaries.iter().find(|s| s.id == id).cloned()
            };
            push_snapshot(&app, &state_arc, &running);
            Ok(serde_json::to_value(added_summary).unwrap_or(Value::Null))
        }
        "rescanGameDirs" => {
            let summaries = {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                guard.rescan_game_dirs();
                guard.game_dir_hints = game_dirs::detect_known_game_dirs(&guard.stored.settings.game_dirs);
                guard.sequence += 1;
                guard.game_dir_summaries.clone()
            };
            push_snapshot(&app, &state_arc, &running);
            Ok(serde_json::to_value(summaries).unwrap_or(json!([])))
        }
        "probeGameDir" => {
            let folder = data.get("path").and_then(|v| v.as_str()).unwrap_or("");
            let (writable, err) = game_dirs::probe_writable(Path::new(folder));
            Ok(json!({ "writable": writable, "error": err }))
        }
        "pickInstallDir" | "pickInstallRoot" => {
            let picked = rfd::FileDialog::new().set_title("选择安装目录").pick_folder();
            let Some(folder) = picked else {
                return Ok(Value::Null);
            };
            let (writable, err) = game_dirs::probe_writable(&folder);
            if !writable {
                return Err(format!("这个目录不可写（{}），请检查权限", err.unwrap_or_default()));
            }
            let folder_str = folder.to_string_lossy().to_string();
            let key = game_dirs::path_key(&folder_str);
            let summary = {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                if !guard
                    .stored
                    .settings
                    .game_dirs
                    .iter()
                    .any(|d| game_dirs::path_key(&d.path) == key)
                {
                    let id = game_dirs::dir_id_for(&folder_str);
                    let label = folder
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_else(|| folder_str.clone())
                        .chars()
                        .take(40)
                        .collect();
                    guard.stored.settings.game_dirs.push(RegisteredGameDir {
                        id,
                        path: folder_str.clone(),
                        label,
                        added_at: chrono::Utc::now().to_rfc3339(),
                    });
                    guard.rescan_game_dirs();
                }
                if action == "pickInstallRoot" {
                    guard.stored.settings.install_root = folder_str;
                }
                guard.sequence += 1;
                guard.save()?;
                guard
                    .game_dir_summaries
                    .iter()
                    .find(|s| game_dirs::path_key(&s.path) == key)
                    .cloned()
            };
            push_snapshot(&app, &state_arc, &running);
            Ok(serde_json::to_value(summary).unwrap_or(Value::Null))
        }
        "dismissGameDirHints" => {
            {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                guard.stored.settings.game_dir_hints_dismissed = true;
                guard.sequence += 1;
                guard.save()?;
            }
            Ok(push_snapshot(&app, &state_arc, &running))
        }
        "renameGameDir" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少目录 ID")?;
            let label: String = data
                .get("label")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .chars()
                .take(40)
                .collect();
            if label.is_empty() {
                return Err("请输入目录名称".into());
            }
            {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                if let Some(row) = guard.stored.settings.game_dirs.iter_mut().find(|d| d.id == id) {
                    row.label = label;
                }
                guard.rescan_game_dirs();
                guard.sequence += 1;
                guard.save()?;
            }
            Ok(push_snapshot(&app, &state_arc, &running))
        }
        "openGameDir" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少目录 ID")?;
            let dir = {
                let guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                guard
                    .stored
                    .settings
                    .game_dirs
                    .iter()
                    .find(|d| d.id == id)
                    .map(|d| d.path.clone())
                    .ok_or("未找到该游戏目录")?
            };
            open::that(dir).map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
        "removeGameDir" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少目录 ID")?;
            let summaries = {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                guard.stored.settings.game_dirs.retain(|d| d.id != id);
                let prefix = format!("ext-{id}-");
                guard.stored.hidden_external.retain(|v| !v.starts_with(&prefix));
                guard.stored.external_settings.retain(|k, _| !k.starts_with(&prefix));
                guard.rescan_game_dirs();
                if let Some(ref sel) = guard.stored.selected {
                    if guard.find_instance(sel).is_none() {
                        guard.stored.selected = guard.all_instances().first().map(|i| i.id.clone());
                    }
                }
                guard.sequence += 1;
                guard.save()?;
                guard.game_dir_summaries.clone()
            };
            push_snapshot(&app, &state_arc, &running);
            Ok(serde_json::to_value(summaries).unwrap_or(json!([])))
        }

        // ==================== INSTANCES ====================
        "select" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                if guard.find_instance(id).is_none() {
                    return Err("未找到指定实例".into());
                }
                guard.stored.selected = Some(id.to_string());
                guard.sequence += 1;
                guard.save()?;
            }
            Ok(push_snapshot(&app, &state_arc, &running))
        }
        "rename" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            let name = data.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
            if name.is_empty() || name.chars().count() > 60 {
                return Err("请输入 1–60 字的名称".into());
            }
            {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                if let Some(inst) = guard.stored.instances.iter_mut().find(|i| i.id == id) {
                    inst.name = name.to_string();
                } else if guard.external_instances.iter().any(|i| i.id == id) {
                    guard.stored.external_settings.entry(id.to_string()).or_default().name =
                        Some(name.to_string());
                    guard.rescan_game_dirs();
                } else {
                    return Err("未找到指定实例".into());
                }
                guard.sequence += 1;
                guard.save()?;
            }
            Ok(push_snapshot(&app, &state_arc, &running))
        }
        "remove" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            if running.is_running(id) {
                return Err("请先退出正在运行的游戏".into());
            }
            let trash_target: Option<PathBuf> = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                if let Some(ext) = g.external_instances.iter().find(|i| i.id == id) {
                    if !ext.mc_root.is_empty() && !ext.version_id.is_empty() {
                        Some(PathBuf::from(&ext.mc_root).join("versions").join(&ext.version_id))
                    } else {
                        None
                    }
                } else if g.stored.instances.iter().any(|i| i.id == id) {
                    Some(g.data_root.join("instances").join(id))
                } else {
                    return Err("未找到指定实例".into());
                }
            };
            if let Some(target_dir) = trash_target {
                if target_dir.exists() {
                    tokio::task::spawn_blocking(move || toolbox::trash_path(&target_dir))
                        .await
                        .map_err(|e| e.to_string())??;
                }
            }
            {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                if guard.external_instances.iter().any(|i| i.id == id) {
                    guard.stored.external_settings.remove(id);
                    guard.stored.hidden_external.retain(|v| v != id);
                    guard.rescan_game_dirs();
                } else {
                    guard.stored.instances.retain(|i| i.id != id);
                }
                if guard.stored.selected.as_deref() == Some(id) {
                    guard.stored.selected = guard.all_instances().first().map(|i| i.id.clone());
                }
                guard.sequence += 1;
                guard.save()?;
            }
            Ok(push_snapshot(&app, &state_arc, &running))
        }
        "instanceSettings" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            let key = data.get("key").and_then(|v| v.as_str()).ok_or("缺少设置键")?;
            let val = data.get("value").cloned().unwrap_or(Value::Null);
            if key == "java" {
                let p = val.as_str().unwrap_or("").trim();
                if !p.is_empty() {
                    java::java_info(Path::new(p))?;
                }
            }
            {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                let is_ext = guard.external_instances.iter().any(|i| i.id == id);
                if is_ext {
                    let ov = guard.stored.external_settings.entry(id.to_string()).or_default();
                    match key {
                        "java" => ov.java = Some(val.as_str().unwrap_or("").to_string()),
                        "memory" => ov.memory = parse_u64_value(&val).filter(|&n| n > 0).map(|n| n as u32),
                        "isolation" => ov.isolation = val.as_bool(),
                        "jvm" => ov.jvm = Some(val.as_str().unwrap_or("").to_string()),
                        "gameArgs" => ov.game_args = Some(val.as_str().unwrap_or("").to_string()),
                        "joinServer" => ov.join_server = Some(val.as_str().unwrap_or("").to_string()),
                        _ => return Err("实例设置无效".into()),
                    }
                    guard.rescan_game_dirs();
                } else if let Some(inst) = guard.stored.instances.iter_mut().find(|i| i.id == id) {
                    match key {
                        "java" => inst.java = Some(val.as_str().unwrap_or("").to_string()),
                        "memory" => inst.memory = parse_u64_value(&val).filter(|&n| n > 0).map(|n| n as u32),
                        "isolation" => {
                            let next_iso = val.as_bool();
                            inst.isolation = next_iso;
                            if let Some(iso) = next_iso {
                                if inst.pack.is_none() && !inst.mc_root.is_empty() {
                                    let ver_id = if inst.version_id.is_empty() {
                                        inst.version.as_str()
                                    } else {
                                        inst.version_id.as_str()
                                    };
                                    inst.directory = launch::resolve_effective_game_dir(
                                        Path::new(&inst.mc_root),
                                        ver_id,
                                        Path::new(&inst.directory),
                                        iso,
                                        false,
                                    )
                                    .to_string_lossy()
                                    .to_string();
                                }
                            }
                        }
                        "jvm" => inst.jvm = Some(val.as_str().unwrap_or("").to_string()),
                        "gameArgs" => inst.game_args = Some(val.as_str().unwrap_or("").to_string()),
                        "joinServer" => inst.join_server = Some(val.as_str().unwrap_or("").to_string()),
                        _ => return Err("实例设置无效".into()),
                    }
                } else {
                    return Err("未找到指定实例".into());
                }
                guard.sequence += 1;
                guard.save()?;
            }
            Ok(push_snapshot(&app, &state_arc, &running))
        }
        "openFolder" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            let kind = data.get("type").and_then(|v| v.as_str()).unwrap_or("root");
            let base = {
                let guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = guard.find_instance(id).ok_or("未找到实例")?;
                PathBuf::from(inst.directory)
            };
            let target = match kind {
                "mod" | "mods" => base.join("mods"),
                "resourcepack" | "resourcepacks" => base.join("resourcepacks"),
                "shader" | "shaderpacks" => base.join("shaderpacks"),
                "saves" | "datapack" => base.join("saves"),
                "screenshots" => base.join("screenshots"),
                "logs" => base.join("logs"),
                _ => base,
            };
            let _ = fs::create_dir_all(&target);
            open::that(target).map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
        "instanceWorlds" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            let dir = {
                let guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = guard.find_instance(id).ok_or("未找到实例")?;
                PathBuf::from(inst.directory)
            };
            Ok(Value::Array(list_worlds_in_dir(&dir)))
        }

        // ==================== ACCOUNTS ====================
        "addOffline" => {
            let name = data.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let acc = accounts::offline_account(name)?;
            {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                guard.stored.accounts.retain(|a| a.id != acc.id);
                guard.stored.account = Some(acc.id.clone());
                guard.stored.accounts.push(acc);
                guard.sequence += 1;
                guard.save()?;
            }
            Ok(push_snapshot(&app, &state_arc, &running))
        }
        "renameOffline" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少账号 ID")?;
            let name = data.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let fresh = accounts::offline_account(name)?;
            {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                if guard
                    .stored
                    .accounts
                    .iter()
                    .any(|a| a.id != id && a.account_type == "offline" && a.profile_id == fresh.profile_id)
                {
                    return Err("已有同名离线账号".into());
                }
                let player = guard
                    .stored
                    .accounts
                    .iter_mut()
                    .find(|a| a.id == id && a.account_type == "offline")
                    .ok_or("离线账号已不存在")?;
                player.name = fresh.name;
                player.profile_id = fresh.profile_id;
                guard.sequence += 1;
                guard.save()?;
            }
            Ok(push_snapshot(&app, &state_arc, &running))
        }
        "addThird" => {
            let address = data.get("address").and_then(|v| v.as_str()).unwrap_or("");
            let username = data.get("username").and_then(|v| v.as_str()).unwrap_or("");
            let password = data.get("password").and_then(|v| v.as_str()).unwrap_or("");
            let acc = accounts::third_party_login(address, username, password).await?;
            {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                guard.stored.account = Some(acc.id.clone());
                guard.stored.accounts.push(acc);
                guard.sequence += 1;
                guard.save()?;
            }
            Ok(push_snapshot(&app, &state_arc, &running))
        }
        "selectAccount" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少账号 ID")?;
            let needs_skin_sync = {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                let Some(acc) = guard.stored.accounts.iter().find(|a| a.id == id).cloned() else {
                    return Err("账号不存在".into());
                };
                let needs = account_needs_microsoft_skin_sync(
                    &acc,
                    &guard.stored.skin_library,
                    &guard.data_root,
                )
                .is_some();
                guard.stored.account = Some(id.to_string());
                guard.sequence += 1;
                guard.save()?;
                needs
            };
            let snap = push_snapshot(&app, &state_arc, &running);
            if needs_skin_sync {
                let app_bg = app.clone();
                let state_bg = Arc::clone(&state_arc);
                let run_bg = Arc::clone(&running);
                let acc_id = id.to_string();
                tokio::spawn(async move {
                    let _ = sync_microsoft_account_skin(&app_bg, &state_bg, &run_bg, &acc_id).await;
                });
            }
            Ok(snap)
        }
        "deleteAccount" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少账号 ID")?;
            {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                guard.stored.accounts.retain(|a| a.id != id);
                if guard.stored.account.as_deref() == Some(id) {
                    guard.stored.account = guard.stored.accounts.first().map(|a| a.id.clone());
                }
                guard.sequence += 1;
                guard.save()?;
            }
            Ok(push_snapshot(&app, &state_arc, &running))
        }
        "beginMicrosoft" => {
            let login_id = uuid::Uuid::new_v4().to_string();
            let client_id = {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                if let Some(prev) = guard.active_login.take() {
                    if let Some(h) = prev.abort {
                        h.abort();
                    }
                }
                guard.active_login = Some(ActiveLogin {
                    view: LoginStatusView {
                        id: login_id.clone(),
                        status: "starting".into(),
                        code: None,
                        url: None,
                        error: None,
                    },
                    link: String::new(),
                    abort: None,
                });
                guard.sequence += 1;
                guard.stored.settings.microsoft_client_id.clone()
            };
            push_snapshot(&app, &state_arc, &running);

            let app_bg = app.clone();
            let state_bg = Arc::clone(&state_arc);
            let run_bg = Arc::clone(&running);
            let lid = login_id.clone();

            let handle = tokio::spawn(async move {
                let st_url = Arc::clone(&state_bg);
                let app_url = app_bg.clone();
                let run_url = Arc::clone(&run_bg);
                let lid_url = lid.clone();

                let st_ver = Arc::clone(&state_bg);
                let app_ver = app_bg.clone();
                let run_ver = Arc::clone(&run_bg);
                let lid_ver = lid.clone();

                let result = accounts::run_microsoft_browser_login(
                    &client_id,
                    move |url| {
                        if let Ok(mut g) = st_url.lock() {
                            if let Some(ref mut active) = g.active_login {
                                if active.view.id == lid_url {
                                    active.view.status = "waiting".into();
                                    active.view.url = Some(url.clone());
                                    active.link = url;
                                    g.sequence += 1;
                                }
                            }
                        }
                        push_snapshot(&app_url, &st_url, &run_url);
                    },
                    move || {
                        if let Ok(mut g) = st_ver.lock() {
                            if let Some(ref mut active) = g.active_login {
                                if active.view.id == lid_ver {
                                    active.view.status = "verifying".into();
                                    g.sequence += 1;
                                }
                            }
                        }
                        push_snapshot(&app_ver, &st_ver, &run_ver);
                    },
                )
                .await;

                let mut logged_in_id: Option<String> = None;
                if let Ok(mut g) = state_bg.lock() {
                    match result {
                        Ok(acc) => {
                            let acc_id = acc.id.clone();
                            g.stored.accounts.retain(|a| a.id != acc.id);
                            g.stored.account = Some(acc_id.clone());
                            g.stored.accounts.push(acc);
                            let _ = g.save();
                            logged_in_id = Some(acc_id);
                            g.active_login = Some(ActiveLogin {
                                view: LoginStatusView {
                                    id: lid,
                                    status: "done".into(),
                                    code: None,
                                    url: None,
                                    error: None,
                                },
                                link: String::new(),
                                abort: None,
                            });
                        }
                        Err(err) => {
                            g.active_login = Some(ActiveLogin {
                                view: LoginStatusView {
                                    id: lid,
                                    status: "failed".into(),
                                    code: None,
                                    url: None,
                                    error: Some(err),
                                },
                                link: String::new(),
                                abort: None,
                            });
                        }
                    }
                    g.sequence += 1;
                }
                push_snapshot(&app_bg, &state_bg, &run_bg);
                if let Some(acc_id) = logged_in_id {
                    let _ = sync_microsoft_account_skin(&app_bg, &state_bg, &run_bg, &acc_id).await;
                }
            });

            if let Ok(mut g) = state_arc.lock() {
                if let Some(ref mut active) = g.active_login {
                    if active.view.id == login_id {
                        active.abort = Some(handle.abort_handle());
                    }
                }
            }
            Ok(json!({ "ok": true }))
        }
        "cancelMicrosoft" => {
            {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                if let Some(prev) = guard.active_login.take() {
                    if let Some(h) = prev.abort {
                        h.abort();
                    }
                }
                guard.sequence += 1;
            }
            Ok(push_snapshot(&app, &state_arc, &running))
        }
        "openMicrosoft" => {
            let link = {
                let guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                guard
                    .active_login
                    .as_ref()
                    .map(|l| l.link.clone())
                    .filter(|s| !s.is_empty())
                    .ok_or("当前没有等待中的 Microsoft 授权")?
            };
            open::that(link).map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }

        // ==================== JAVA & MEMORY & MANIFEST ====================
        "launchInfo" => {
            let id = data.get("id").and_then(|v| v.as_str());
            let modded = {
                let guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                let target_id = id.or(guard.stored.selected.as_deref());
                target_id
                    .and_then(|i| guard.find_instance(i))
                    .map(|inst| inst.loader != "vanilla")
                    .unwrap_or(false)
            };
            Ok(serde_json::to_value(java::memory_info(modded)).unwrap_or(json!({})))
        }
        "listJava" => {
            let force_refresh = data.get("refresh").and_then(|v| v.as_bool()).unwrap_or(false);
            if force_refresh {
                java::invalidate_java_cache();
            }
            let (extras, root) = {
                let guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                let mut extras = vec![guard.stored.settings.java.clone()];
                for inst in guard.all_instances() {
                    if let Some(j) = inst.java {
                        extras.push(j);
                    }
                }
                (extras, guard.data_root.clone())
            };
            let list = tokio::task::spawn_blocking(move || java::list_java(&extras, &root))
                .await
                .map_err(|e| e.to_string())?;
            Ok(serde_json::to_value(list).unwrap_or(json!([])))
        }
        "pickJava" => {
            let inst_id = data.get("instance").and_then(|v| v.as_str()).map(String::from);
            let picked = rfd::FileDialog::new()
                .set_title("选择 Java 可执行文件 (java.exe)")
                .add_filter("Java 可执行文件", &["exe"])
                .pick_file();
            let Some(file) = picked else {
                return Ok(Value::Bool(false));
            };
            let fname = file
                .file_name()
                .map(|n| n.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default();
            if fname != "java.exe" && fname != "javaw.exe" {
                return Err("请选择 java.exe".into());
            }
            let console_java = file.parent().unwrap_or(&file).join("java.exe");
            java::java_info(&console_java)?;
            let java_str = console_java.to_string_lossy().to_string();
            {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                if let Some(id) = inst_id {
                    if guard.external_instances.iter().any(|i| i.id == id) {
                        guard.stored.external_settings.entry(id).or_default().java = Some(java_str);
                        guard.rescan_game_dirs();
                    } else if let Some(inst) = guard.stored.instances.iter_mut().find(|i| i.id == id) {
                        inst.java = Some(java_str);
                    }
                } else {
                    guard.stored.settings.java = java_str;
                }
                guard.sequence += 1;
                guard.save()?;
            }
            push_snapshot(&app, &state_arc, &running);
            Ok(Value::Bool(true))
        }
        "manifest" => {
            let force = data.get("force").and_then(|v| v.as_bool()).unwrap_or(false);
            let (root, source) = {
                let guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                (guard.data_root.clone(), guard.stored.settings.source.clone())
            };
            let m = manifest::fetch_manifest(&root, &source, force).await?;
            Ok(json!({
                "latest": m.latest,
                "versions": m.versions.into_iter().map(|v| json!({
                    "id": v.id,
                    "type": v.version_type,
                    "releaseTime": v.release_time
                })).collect::<Vec<_>>()
            }))
        }

        // ==================== LAUNCH & STOP MINECRAFT ====================
        "launch" => {
            let id = data
                .get("id")
                .and_then(|v| v.as_str())
                .map(String::from)
                .or_else(|| state_arc.lock().ok().and_then(|g| g.stored.selected.clone()))
                .ok_or("请先选择一个游戏实例")?;
            if running.is_running(&id) {
                return Err("该实例已在运行中".into());
            }

            let (inst, settings, acc, data_root) = {
                let guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = guard.find_instance(&id).ok_or("未找到指定游戏实例")?;
                let acc_id = guard.stored.account.as_deref().ok_or("请先添加并选择账号")?;
                let acc = guard
                    .stored
                    .accounts
                    .iter()
                    .find(|a| a.id == acc_id)
                    .cloned()
                    .ok_or("所选账号不存在")?;
                (inst, guard.stored.settings.clone(), acc, guard.data_root.clone())
            };

            let (session, maybe_updated_acc) = accounts::authorize_account(&acc).await?;
            if let Some(updated) = maybe_updated_acc {
                if let Ok(mut g) = state_arc.lock() {
                    if let Some(slot) = g.stored.accounts.iter_mut().find(|a| a.id == updated.id) {
                        *slot = updated;
                    }
                    let _ = g.save();
                }
            }

            let mc_root = if inst.mc_root.is_empty() {
                PathBuf::from(&inst.directory)
            } else {
                PathBuf::from(&inst.mc_root)
            };
            let version_id = if inst.version_id.is_empty() {
                inst.version.clone()
            } else {
                inst.version_id.clone()
            };

            let memory_mib = if let Some(m) = inst.memory.filter(|&v| v > 0) {
                (m as u64) * 1024
            } else if settings.memory_mode == "auto" {
                java::memory_info(inst.loader != "vanilla").recommended
            } else {
                (settings.memory.max(1) as u64) * 1024
            };

            let (fullscreen, width, height) = match settings.window_mode.as_str() {
                "fullscreen" => (true, None, None),
                "custom" => (false, Some(settings.window_width), Some(settings.window_height)),
                "launcher" => {
                    let dims = win.as_ref().and_then(|w| {
                        let phys = w.inner_size().ok()?;
                        let scale = w.scale_factor().ok().unwrap_or(1.0).max(0.5);
                        let lw = ((phys.width as f64) / scale).round() as u32;
                        let lh = ((phys.height as f64) / scale).round() as u32;
                        Some((lw.clamp(640, 8192), lh.saturating_sub(54).clamp(360, 8192)))
                    });
                    match dims {
                        Some((w, h)) => (false, Some(w), Some(h)),
                        None => (false, Some(1160), Some(686)),
                    }
                }
                _ => (false, None, None),
            };

            let join_address = data
                .get("address")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(String::from)
                .or_else(|| inst.join_server.clone().filter(|s| !s.is_empty()));
            let join_world = data
                .get("world")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(String::from);

            let app_lan = app.clone();
            let state_lan = Arc::clone(&state_arc);
            let run_lan = Arc::clone(&running);
            let id_lan = id.clone();
            let on_lan_port: Arc<dyn Fn(u16) + Send + Sync> = Arc::new(move |port| {
                run_lan.set_lan_port(&id_lan, port);
                push_snapshot(&app_lan, &state_lan, &run_lan);
            });

            // Offload Java resolution + classpath/natives prep + process spawn to blocking thread pool
            let explicit_java = inst
                .java
                .as_deref()
                .filter(|s| !s.is_empty())
                .or_else(|| (!settings.java.is_empty()).then_some(settings.java.as_str()))
                .map(PathBuf::from);
            let launch_id = id.clone();
            let effective_iso = inst.isolation.unwrap_or(true);
            let launch_game_dir = launch::resolve_effective_game_dir(
                &mc_root,
                &version_id,
                Path::new(&inst.directory),
                effective_iso,
                inst.pack.is_some(),
            );
            let launch_priority = settings.launch_priority.clone();
            // Per UI spec: instance-specific JVM/game args override global args when non-empty
            let launch_extra_jvm = inst
                .jvm
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .unwrap_or_else(|| settings.jvm.clone());
            let launch_extra_game = inst
                .game_args
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .unwrap_or_else(|| settings.game_args.clone());
            let launch_log_file = data_root.join("logs").join(format!("game-{id}.log"));
            let launch_data_root = data_root.clone();
            let launch_kb_target = keybinds::InstanceSyncTarget {
                id: id.clone(),
                name: inst.name.clone(),
                version: inst.version.clone(),
                loader: inst.loader.clone(),
                game_dir: launch_game_dir.to_string_lossy().to_string(),
            };
            let launch_kb_cfg = state_arc
                .lock()
                .ok()
                .map(|g| g.stored.keybinds.clone())
                .unwrap_or_default();
            let exit_kb_target = launch_kb_target.clone();

            let (mut child, pre_kb_issues, pre_launch_keys) = tokio::task::spawn_blocking(move || -> Result<(std::process::Child, Vec<keybinds::KeybindIssue>, HashMap<String, String>), String> {
                // Best-effort pre-launch incremental keybind sync (never blocks launch)
                let pre_issues = keybinds::sync_instance_options(&launch_kb_cfg, &launch_kb_target)
                    .map(|o| o.issues)
                    .unwrap_or_default();
                let pre_keys = keybinds::read_options_key_map(&launch_game_dir);
                let java_exe = match explicit_java {
                    Some(p) => p,
                    None => {
                        let req_major = launch::required_java_major(&mc_root, &version_id);
                        let found = java::list_java(&[], &launch_data_root);
                        java::pick_java_for_major(&found, req_major)
                            .map(|j| PathBuf::from(&j.path))
                            .ok_or("未检测到可用的 Java，请在「设置 → 启动」中选择 java.exe")?
                    }
                };
                let spawned = launch::spawn_minecraft(LaunchParams {
                    instance_id: launch_id,
                    version_id,
                    mc_root,
                    game_dir: launch_game_dir,
                    java_exe,
                    memory_mib,
                    priority: launch_priority,
                    fullscreen,
                    width,
                    height,
                    extra_jvm: launch_extra_jvm,
                    extra_game: launch_extra_game,
                    join_address,
                    join_world,
                    session,
                    log_file: launch_log_file,
                    launcher_version: APP_VERSION.into(),
                    on_lan_port: Some(on_lan_port),
                })?;
                Ok((spawned, pre_issues, pre_keys))
            })
            .await
            .map_err(|e| format!("启动任务异常：{e}"))??;

            if !pre_kb_issues.is_empty() {
                if let Ok(mut guard) = state_arc.lock() {
                    guard.stored.keybinds.issues.retain(|i| i.instance_id != id);
                    guard.stored.keybinds.issues.extend(pre_kb_issues);
                }
            }

            let pid = child.id();
            let started_at = now_ms();
            running.insert(id.clone(), pid);
            {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                guard.play_started_at.insert(id.clone(), started_at);
                let iso_now = chrono::Utc::now().to_rfc3339();
                if inst.external {
                    guard.stored.external_settings.entry(id.clone()).or_default().played = Some(iso_now.clone());
                    if let Some(row) = guard.external_instances.iter_mut().find(|i| i.id == id) {
                        row.played = Some(iso_now);
                    }
                } else if let Some(row) = guard.stored.instances.iter_mut().find(|i| i.id == id) {
                    row.played = Some(iso_now);
                }
                guard.sequence += 1;
                let _ = guard.save();
            }
            push_snapshot(&app, &state_arc, &running);

            let hide_on_launch = settings.launch_visibility == "hide";
            if settings.launch_visibility == "minimize" {
                if let Some(w) = win.as_ref() {
                    let _ = w.minimize();
                }
            } else if hide_on_launch {
                if let Some(w) = win.as_ref() {
                    let _ = w.hide();
                }
            }

            // Monitor game exit asynchronously
            let app_exit = app.clone();
            let state_exit = Arc::clone(&state_arc);
            let run_exit = Arc::clone(&running);
            let id_exit = id.clone();
            let is_ext = inst.external;
            std::thread::spawn(move || {
                let _ = child.wait();
                run_exit.remove(&id_exit);
                let elapsed = now_ms().saturating_sub(started_at);
                // Read options.txt & localize any in-game changes OUTSIDE the state lock
                let post_exit_keys = keybinds::read_options_key_map(Path::new(&exit_kb_target.game_dir));
                let mut kb_work = state_exit
                    .lock()
                    .ok()
                    .map(|g| g.stored.keybinds.clone());
                let mut captured_changes = 0usize;
                if let Some(ref mut kb_cfg) = kb_work {
                    captured_changes = keybinds::absorb_in_game_changes(
                        kb_cfg,
                        &exit_kb_target,
                        &pre_launch_keys,
                        &post_exit_keys,
                    );
                }
                if let Ok(mut g) = state_exit.lock() {
                    g.play_started_at.remove(&id_exit);
                    if let Some(kb_cfg) = kb_work {
                        g.stored.keybinds = kb_cfg;
                    }
                    if is_ext {
                        g.stored.external_settings.entry(id_exit.clone()).or_default().playtime_ms += elapsed;
                        if let Some(row) = g.external_instances.iter_mut().find(|i| i.id == id_exit) {
                            row.playtime_ms += elapsed;
                        }
                    } else if let Some(row) = g.stored.instances.iter_mut().find(|i| i.id == id_exit) {
                        row.playtime_ms += elapsed;
                    }
                    if elapsed > 0 {
                        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
                        *g.stored.daily_playtime.entry(today).or_insert(0) += elapsed;
                        if g.stored.daily_playtime.len() > 60 {
                            let cutoff = (chrono::Local::now() - chrono::Duration::days(60))
                                .format("%Y-%m-%d")
                                .to_string();
                            g.stored.daily_playtime.retain(|k, _| k.as_str() >= cutoff.as_str());
                        }
                    }
                    g.sequence += 1;
                    let _ = g.save();
                }
                if captured_changes > 0 {
                    let _ = app_exit.emit(
                        "launcher:notice",
                        json!({ "text": format!("已同步游戏内更改的 {captured_changes} 项键位到全局配置") }),
                    );
                }
                if hide_on_launch {
                    if let Some(w) = app_exit.get_webview_window("main") {
                        let _ = w.show();
                        let _ = w.unminimize();
                        let _ = w.set_focus();
                    }
                }
                push_snapshot(&app_exit, &state_exit, &run_exit);
            });

            Ok(json!({ "ok": true, "pid": pid }))
        }
        "stopGame" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            running.stop(id)?;
            Ok(json!({ "ok": true }))
        }

        // ==================== SERVERS & PROBE ====================
        "serverStatus" => {
            let addr = data.get("address").and_then(|v| v.as_str()).unwrap_or("");
            let status = servers::query_server_status(addr).await;
            Ok(serde_json::to_value(status).unwrap_or(Value::Null))
        }
        "probe" => {
            let addr = data.get("address").and_then(|v| v.as_str()).unwrap_or("");
            Ok(Value::Bool(servers::probe_tcp(addr).await))
        }

        // ==================== MISC UTILITIES ====================
        "background" => {
            let guard = state_arc.lock().map_err(|_| "状态锁异常")?;
            Ok(Value::String(read_background_data_url(&guard.stored.background_file)))
        }
        "pickBackground" => {
            let picked = rfd::FileDialog::new()
                .set_title("选择背景图片")
                .add_filter("图片", &["png", "jpg", "jpeg", "webp"])
                .pick_file();
            let Some(file_path) = picked else {
                return Ok(Value::Null);
            };
            let dest_url = {
                let mut guard = state_arc.lock().map_err(|_| "状态锁异常")?;
                guard.stored.background_file = file_path.to_string_lossy().to_string();
                guard.stored.settings.background = "image".into();
                guard.sequence += 1;
                guard.save()?;
                read_background_data_url(&guard.stored.background_file)
            };
            push_snapshot(&app, &state_arc, &running);
            Ok(Value::String(dest_url))
        }
        "copy" => {
            let text = data.get("text").and_then(|v| v.as_str()).unwrap_or("");
            let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
            cb.set_text(text.to_string()).map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
        "open" => {
            let key = data.get("key").and_then(|v| v.as_str()).unwrap_or("");
            let url = match key {
                "github" => updater::GITHUB_REPO_URL,
                "releases" | "update" => updater::GITHUB_RELEASES_PAGE,
                "help" => "https://help.minecraft.net/hc/zh-cn",
                "optifine" => "https://optifine.net/downloads",
                "microsoft" => "https://www.microsoft.com/link",
                "sakura" => "https://www.natfrp.com/user/",
                _ => return Err("未知的外部链接".into()),
            };
            open::that(url).map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }

        // ==================== M2: INSTALLERS & JOB QUEUE ====================
        "loaderVersions" => {
            let version = data.get("version").and_then(|v| v.as_str()).unwrap_or("");
            let loader = data.get("loader").and_then(|v| v.as_str()).unwrap_or("");
            let prefer_mirror = state_arc
                .lock()
                .map(|g| g.stored.settings.source == "mirror")
                .unwrap_or(false);
            let list = installer::loader_versions(version, loader, prefer_mirror).await?;
            Ok(serde_json::to_value(list).unwrap_or(json!([])))
        }
        "pickOptifine" => {
            let picked = rfd::FileDialog::new()
                .set_title("选择 OptiFine 安装包")
                .add_filter("OptiFine 安装包", &["jar"])
                .pick_file();
            let Some(path) = picked else {
                return Ok(Value::Null);
            };
            let name = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("OptiFine.jar")
                .to_string();
            if let Ok(mut g) = state_arc.lock() {
                g.optifine_file = Some(path);
            }
            Ok(Value::String(name))
        }
        "install" => {
            let job_mgr = app
                .try_state::<JobManager>()
                .ok_or("任务管理器未初始化")?
                .inner()
                .clone();
            let version = data
                .get("version")
                .and_then(|v| v.as_str())
                .ok_or("请选择游戏版本")?
                .to_string();
            let loader = data
                .get("loader")
                .and_then(|v| v.as_str())
                .unwrap_or("vanilla")
                .to_string();
            if !installer::is_valid_loader(&loader) {
                return Err("加载器无效".into());
            }
            let loader_version = data
                .get("loaderVersion")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let name = data
                .get("name")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("Minecraft {version}"));
            if name.chars().count() > 60 {
                return Err("实例名称不能超过 60 字".into());
            }
            let use_local_optifine = data
                .get("useLocalOptifine")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let dir_id = data
                .get("dirId")
                .and_then(|v| v.as_str())
                .map(String::from);
            let isolation_mode = data
                .get("isolationMode")
                .and_then(|v| v.as_str())
                .map(String::from);

            let (data_root, prefer_mirror, threads, default_java, optifine_file, target_dir, reuse_roots, default_iso) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                if g.stored
                    .instances
                    .iter()
                    .any(|i| i.name.eq_ignore_ascii_case(&name))
                {
                    return Err(format!("实例名称「{name}」已存在，请换一个名称"));
                }
                let tdir = if let Some(did) = &dir_id {
                    let row = g
                        .stored
                        .settings
                        .game_dirs
                        .iter()
                        .find(|d| &d.id == did)
                        .ok_or("安装目录未添加，请先在游戏目录中添加")?;
                    let p = PathBuf::from(&row.path);
                    let (writable, probe_err) = game_dirs::probe_writable(&p);
                    if !writable {
                        return Err(format!(
                            "安装目录不可写（{}）",
                            probe_err.unwrap_or_default()
                        ));
                    }
                    Some((row.id.clone(), row.label.clone(), p))
                } else {
                    None
                };
                let mut reuse = Vec::new();
                if let Ok(appdata) = std::env::var("APPDATA") {
                    reuse.push(PathBuf::from(appdata).join(".minecraft"));
                }
                for d in &g.stored.settings.game_dirs {
                    reuse.push(PathBuf::from(&d.path));
                }
                (
                    g.data_root.clone(),
                    g.stored.settings.source == "mirror",
                    g.stored.settings.threads as usize,
                    g.stored.settings.java.clone(),
                    if loader == "optifine" && use_local_optifine {
                        g.optifine_file.clone()
                    } else {
                        None
                    },
                    tdir,
                    reuse,
                    g.stored.settings.default_isolation.clone(),
                )
            };

            let inst_id = uuid::Uuid::new_v4().to_string();
            let job_label = format!("安装 {name}");
            let job_key = Some(format!("install/{}", name.to_lowercase()));
            let state_ref = Arc::clone(&state_arc);
            let app_ref = app.clone();
            let run_ref = Arc::clone(&running);

            let task_id = job_mgr.add(
                job_label,
                job_key,
                None,
                Arc::new(move |job_handle| {
                    let version = version.clone();
                    let loader = loader.clone();
                    let loader_version = loader_version.clone();
                    let name = name.clone();
                    let inst_id = inst_id.clone();
                    let data_root = data_root.clone();
                    let default_java = default_java.clone();
                    let optifine_file = optifine_file.clone();
                    let target_dir = target_dir.clone();
                    let reuse_roots = reuse_roots.clone();
                    let default_iso = default_iso.clone();
                    let isolation_mode = isolation_mode.clone();
                    let state_ref = Arc::clone(&state_ref);
                    let app_ref = app_ref.clone();
                    let run_ref = Arc::clone(&run_ref);

                    Box::pin(async move {
                        let base_existed = target_dir
                            .as_ref()
                            .map(|(_, _, p)| p.join("versions").join(&version).exists())
                            .unwrap_or(true);
                        let spec = InstallSpec {
                            version: version.clone(),
                            loader: loader.clone(),
                            loader_version: loader_version.clone(),
                            dir_path: target_dir.as_ref().map(|(_, _, p)| p.clone()),
                            java_override: default_java,
                            optifine_file,
                        };
                        let installed = installer::install_game(
                            &spec,
                            &data_root,
                            &reuse_roots,
                            prefer_mirror,
                            threads,
                            &job_handle,
                        )
                        .await?;

                        let final_profile = if let Some((_, _, ref dir_p)) = target_dir {
                            installer::materialize_named_profile(
                                dir_p,
                                &name,
                                &installed.profile,
                                &version,
                                loader == "vanilla",
                                !base_existed,
                            )
                            .unwrap_or_else(|_| installed.profile.clone())
                        } else {
                            installed.profile.clone()
                        };

                        let iso_mode = isolation_mode.as_deref().unwrap_or(default_iso.as_str());
                        let isolated = match iso_mode {
                            "shared" => false,
                            "modded" => loader != "vanilla",
                            "preview" => launch::is_preview_version(&version),
                            "modded-preview" => loader != "vanilla" || launch::is_preview_version(&version),
                            _ => true,
                        };
                        let (mc_root_str, game_dir_path) = if let Some((_, _, ref dir_p)) = target_dir
                        {
                            let gd = if isolated {
                                dir_p.join("versions").join(&final_profile)
                            } else {
                                dir_p.clone()
                            };
                            (dir_p.to_string_lossy().to_string(), gd)
                        } else {
                            let gd = if isolated {
                                data_root.join("instances").join(&inst_id)
                            } else {
                                data_root.join("shared-game")
                            };
                            (
                                data_root.join("runtime").to_string_lossy().to_string(),
                                gd,
                            )
                        };
                        let _ = fs::create_dir_all(&game_dir_path);

                        {
                            let mut g = state_ref.lock().map_err(|_| "状态锁异常".to_string())?;
                            if !g.stored.instances.iter().any(|i| i.id == inst_id) {
                                g.stored.instances.push(InstanceRecord {
                                    id: inst_id.clone(),
                                    name: name.clone(),
                                    version: version.clone(),
                                    loader: loader.clone(),
                                    loader_version: installed.loader_version.clone(),
                                    version_id: final_profile.clone(),
                                    directory: game_dir_path.to_string_lossy().to_string(),
                                    mc_root: mc_root_str,
                                    java: None,
                                    memory: None,
                                    isolation: Some(isolated),
                                    jvm: None,
                                    game_args: None,
                                    join_server: None,
                                    played: None,
                                    playtime_ms: 0,
                                    external: false,
                                    dir_id: target_dir.as_ref().map(|(id, _, _)| id.clone()),
                                    dir_label: target_dir.as_ref().map(|(_, lbl, _)| lbl.clone()),
                                    pack: None,
                                    pack_backup: None,
                                    pack_recovery_needed: false,
                                });
                                g.stored.selected = Some(inst_id.clone());
                                g.sequence += 1;
                                let _ = g.save();
                            }
                        }
                        push_snapshot(&app_ref, &state_ref, &run_ref);
                        Ok(Some(inst_id))
                    })
                }),
            );
            Ok(Value::String(task_id))
        }
        "installLoader" => {
            let job_mgr = app
                .try_state::<JobManager>()
                .ok_or("任务管理器未初始化")?
                .inner()
                .clone();
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            let loader = data
                .get("loader")
                .and_then(|v| v.as_str())
                .ok_or("缺少加载器类型")?
                .to_string();
            let loader_title = match loader.as_str() {
                "fabric" => "Fabric",
                "neoforge" => "NeoForge",
                "forge" => "Forge",
                "quilt" => "Quilt",
                _ => return Err("不支持的模组加载器".into()),
            };
            if running.is_running(id) {
                return Err("请先退出游戏".into());
            }
            let (inst, data_root, prefer_mirror, threads, default_java, reuse_roots) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = g.find_instance(id).ok_or("找不到指定实例")?;
                let mut reuse = Vec::new();
                if let Ok(appdata) = std::env::var("APPDATA") {
                    reuse.push(PathBuf::from(appdata).join(".minecraft"));
                }
                for d in &g.stored.settings.game_dirs {
                    reuse.push(PathBuf::from(&d.path));
                }
                (
                    inst,
                    g.data_root.clone(),
                    g.stored.settings.source == "mirror",
                    g.stored.settings.threads as usize,
                    g.stored.settings.java.clone(),
                    reuse,
                )
            };
            let mut loader_version = data
                .get("loaderVersion")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if loader_version.is_empty() {
                let list = installer::loader_versions(&inst.version, &loader, prefer_mirror).await?;
                loader_version = list
                    .first()
                    .map(|r| r.id.clone())
                    .ok_or_else(|| format!("Minecraft {} 暂无可用的 {loader_title} 版本", inst.version))?;
            }
            let inst_id = inst.id.clone();
            let label = format!("为 {} 安装 {loader_title}", inst.name);
            let state_ref = Arc::clone(&state_arc);
            let app_ref = app.clone();
            let run_ref = Arc::clone(&running);

            let task_id = job_mgr.add(
                label,
                Some(format!("repair/{inst_id}")),
                None,
                Arc::new(move |job_handle| {
                    let inst = inst.clone();
                    let loader = loader.clone();
                    let loader_version = loader_version.clone();
                    let data_root = data_root.clone();
                    let default_java = default_java.clone();
                    let reuse_roots = reuse_roots.clone();
                    let state_ref = Arc::clone(&state_ref);
                    let app_ref = app_ref.clone();
                    let run_ref = Arc::clone(&run_ref);
                    Box::pin(async move {
                        let spec = InstallSpec {
                            version: inst.version.clone(),
                            loader: loader.clone(),
                            loader_version: loader_version.clone(),
                            dir_path: if inst.mc_root.is_empty() {
                                None
                            } else {
                                Some(PathBuf::from(&inst.mc_root))
                            },
                            java_override: inst.java.clone().unwrap_or(default_java),
                            optifine_file: None,
                        };
                        let installed = installer::install_game(
                            &spec,
                            &data_root,
                            &reuse_roots,
                            prefer_mirror,
                            threads,
                            &job_handle,
                        )
                        .await?;
                        if inst.external && !inst.mc_root.is_empty() {
                            installer::merge_loader_profile_in_place(
                                Path::new(&inst.mc_root),
                                &inst.version_id,
                                &installed.profile,
                                &inst.version,
                            )?;
                        }
                        {
                            let mut g = state_ref.lock().map_err(|_| "状态锁异常".to_string())?;
                            if let Some(row) = g.stored.instances.iter_mut().find(|i| i.id == inst.id)
                            {
                                row.loader = loader;
                                row.loader_version = installed.loader_version;
                                row.version_id = installed.profile;
                            } else {
                                g.rescan_game_dirs();
                            }
                            g.sequence += 1;
                            let _ = g.save();
                        }
                        push_snapshot(&app_ref, &state_ref, &run_ref);
                        Ok(Some(inst.id))
                    })
                }),
            );
            Ok(Value::String(task_id))
        }
        "repair" => {
            let job_mgr = app
                .try_state::<JobManager>()
                .ok_or("任务管理器未初始化")?
                .inner()
                .clone();
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            if running.is_running(id) {
                return Err("请先退出游戏".into());
            }
            let (inst, data_root, prefer_mirror, threads, default_java, optifine_file, reuse_roots) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = g.find_instance(id).ok_or("找不到指定实例")?;
                let mut reuse = Vec::new();
                if let Ok(appdata) = std::env::var("APPDATA") {
                    reuse.push(PathBuf::from(appdata).join(".minecraft"));
                }
                for d in &g.stored.settings.game_dirs {
                    reuse.push(PathBuf::from(&d.path));
                }
                (
                    inst,
                    g.data_root.clone(),
                    g.stored.settings.source == "mirror",
                    g.stored.settings.threads as usize,
                    g.stored.settings.java.clone(),
                    g.optifine_file.clone(),
                    reuse,
                )
            };

            let state_ref = Arc::clone(&state_arc);
            let app_ref = app.clone();
            let run_ref = Arc::clone(&running);

            let label = format!("修复 {}", inst.name);
            let task_id = job_mgr.add(
                label,
                Some(format!("repair/{}", inst.id)),
                None,
                Arc::new(move |job_handle| {
                    let inst = inst.clone();
                    let data_root = data_root.clone();
                    let default_java = default_java.clone();
                    let optifine_file = optifine_file.clone();
                    let reuse_roots = reuse_roots.clone();
                    let state_ref = Arc::clone(&state_ref);
                    let app_ref = app_ref.clone();
                    let run_ref = Arc::clone(&run_ref);
                    Box::pin(async move {
                        if inst.external {
                            // Full verify & repair of mounted profile + libraries + assets
                            let mc_root = PathBuf::from(&inst.mc_root);
                            let _ = installer::verify_instance(
                                &mc_root,
                                &inst.version_id,
                                &reuse_roots,
                                prefer_mirror,
                                threads,
                                &job_handle,
                            )
                            .await?;
                            if let Ok(mut g) = state_ref.lock() {
                                g.rescan_game_dirs();
                                g.sequence += 1;
                            }
                            push_snapshot(&app_ref, &state_ref, &run_ref);
                            return Ok(Some(inst.id));
                        }
                        let spec = InstallSpec {
                            version: inst.version.clone(),
                            loader: inst.loader.clone(),
                            loader_version: inst.loader_version.clone(),
                            dir_path: if inst.mc_root.is_empty() {
                                None
                            } else {
                                Some(PathBuf::from(&inst.mc_root))
                            },
                            java_override: inst.java.clone().unwrap_or(default_java),
                            optifine_file,
                        };
                        let installed = installer::install_game(
                            &spec,
                            &data_root,
                            &reuse_roots,
                            prefer_mirror,
                            threads,
                            &job_handle,
                        )
                        .await?;
                        {
                            let mut g = state_ref.lock().map_err(|_| "状态锁异常".to_string())?;
                            if let Some(row) = g.stored.instances.iter_mut().find(|i| i.id == inst.id)
                            {
                                row.loader_version = installed.loader_version;
                                row.version_id = installed.profile;
                                g.sequence += 1;
                                let _ = g.save();
                            }
                        }
                        push_snapshot(&app_ref, &state_ref, &run_ref);
                        Ok(Some(inst.id))
                    })
                }),
            );
            Ok(Value::String(task_id))
        }
        "pause" => {
            if let Some(mgr) = app.try_state::<JobManager>() {
                let paused = data.get("paused").and_then(|v| v.as_bool()).unwrap_or(false);
                mgr.set_global_pause(paused);
            }
            Ok(json!({ "ok": true }))
        }
        "pauseTask" => {
            if let (Some(mgr), Some(id)) = (
                app.try_state::<JobManager>(),
                data.get("id").and_then(|v| v.as_str()),
            ) {
                mgr.pause_task(id);
            }
            Ok(json!({ "ok": true }))
        }
        "resumeTask" => {
            if let (Some(mgr), Some(id)) = (
                app.try_state::<JobManager>(),
                data.get("id").and_then(|v| v.as_str()),
            ) {
                mgr.resume_task(id);
            }
            Ok(json!({ "ok": true }))
        }
        "cancelTask" => {
            if let (Some(mgr), Some(id)) = (
                app.try_state::<JobManager>(),
                data.get("id").and_then(|v| v.as_str()),
            ) {
                mgr.cancel_task(id);
            }
            Ok(json!({ "ok": true }))
        }
        "prioritizeTask" => {
            if let (Some(mgr), Some(id)) = (
                app.try_state::<JobManager>(),
                data.get("id").and_then(|v| v.as_str()),
            ) {
                mgr.prioritize_task(id);
            }
            Ok(json!({ "ok": true }))
        }
        "retry" => {
            let mgr = app.try_state::<JobManager>().ok_or("任务管理器未初始化")?;
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少任务 ID")?;
            let new_id = mgr.retry_task(id)?;
            Ok(Value::String(new_id))
        }
        "dismissTask" | "removeTask" => {
            if let (Some(mgr), Some(id)) = (
                app.try_state::<JobManager>(),
                data.get("id").and_then(|v| v.as_str()),
            ) {
                mgr.dismiss_task(id);
            }
            Ok(json!({ "ok": true }))
        }
        "clearFinishedTasks" => {
            if let Some(mgr) = app.try_state::<JobManager>() {
                mgr.clear_finished();
            }
            Ok(json!({ "ok": true }))
        }

        // ==================== M3: CONTENT STORE, MODPACKS, FILES & NBT ====================
        "projectSearch" => {
            let prefer_mirror = state_arc
                .lock()
                .map(|g| g.stored.settings.source == "mirror")
                .unwrap_or(false);
            content::project_search(&data, prefer_mirror).await
        }
        "projectVersions" => {
            let prefer_mirror = state_arc
                .lock()
                .map(|g| g.stored.settings.source == "mirror")
                .unwrap_or(false);
            content::project_versions(&data, prefer_mirror).await
        }
        "projectDetail" => {
            let prefer_mirror = state_arc
                .lock()
                .map(|g| g.stored.settings.source == "mirror")
                .unwrap_or(false);
            content::project_detail(&data, prefer_mirror).await
        }
        "openExternalUrl" => {
            let raw = data.get("url").and_then(|v| v.as_str()).unwrap_or("").trim();
            if !(raw.starts_with("https://") || raw.starts_with("http://")) || raw.len() > 800 {
                return Err("链接格式无效".into());
            }
            open::that(raw).map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
        "projectDependencies" => {
            let prefer_mirror = state_arc
                .lock()
                .map(|g| g.stored.settings.source == "mirror")
                .unwrap_or(false);
            content::project_dependencies(&data, prefer_mirror).await
        }
        "checkInstalledDeps" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            let deps: Vec<content::DepCheckInput> = data
                .get("deps")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or_default();
            if deps.is_empty() {
                return Ok(json!({}));
            }
            let game_dir = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = g.find_instance(id).ok_or("找不到指定实例")?;
                PathBuf::from(inst.directory)
            };
            let found = tokio::task::spawn_blocking(move || {
                content::check_installed_deps(&game_dir, &deps)
            })
            .await
            .map_err(|e| format!("检测前置资源失败: {e}"))?;
            Ok(serde_json::to_value(found).unwrap_or(json!({})))
        }
        "projectAlternate" => Ok(Value::Null),
        "projectAlternates" => Ok(json!({})),
        "projectIcon" => {
            let url = data.get("url").and_then(|v| v.as_str()).unwrap_or("");
            let alternates: Vec<String> = data
                .get("alternates")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            let data_root = state_arc
                .lock()
                .map(|g| g.data_root.clone())
                .map_err(|_| "状态锁异常")?;
            let data_url = content::project_icon_data_url(&data_root, url, &alternates).await?;
            Ok(Value::String(data_url))
        }
        "openWiki" => {
            let url = data.get("url").and_then(|v| v.as_str()).unwrap_or("");
            if !content::is_valid_wiki_url(url) {
                return Err("MC 百科链接无效".into());
            }
            open::that(url).map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
        "openProjectPage" => {
            let platform = data.get("platform").and_then(|v| v.as_str()).unwrap_or("");
            let kind = data.get("type").and_then(|v| v.as_str()).unwrap_or("mod");
            let slug = data.get("slug").and_then(|v| v.as_str()).unwrap_or("");
            let id = data.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let url = if platform == "modrinth" {
                let target = if !slug.is_empty() { slug } else { id };
                if target.is_empty() {
                    return Err("Modrinth 页面链接无效".into());
                }
                format!("https://modrinth.com/{kind}/{target}")
            } else if platform == "curseforge" {
                let seg = match kind {
                    "mod" => "mc-mods",
                    "modpack" => "modpacks",
                    "resourcepack" => "texture-packs",
                    "shader" => "shaders",
                    "datapack" => "data-packs",
                    _ => return Err("不支持的资源类型".into()),
                };
                if slug.is_empty() {
                    return Err("CurseForge 页面链接无效".into());
                }
                format!("https://www.curseforge.com/minecraft/{seg}/{slug}")
            } else {
                return Err("不支持的资源平台".into());
            };
            open::that(url).map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
        "openProjectFile" => {
            let slug = data.get("slug").and_then(|v| v.as_str()).unwrap_or("");
            let file_id = data.get("fileId").and_then(|v| v.as_str()).unwrap_or("");
            let url = if !slug.is_empty() && !file_id.is_empty() {
                format!("https://www.curseforge.com/minecraft/mc-mods/{slug}/files/{file_id}")
            } else {
                "https://www.curseforge.com/minecraft".into()
            };
            open::that(url).map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
        "downloadProject" => {
            let job_mgr = app
                .try_state::<JobManager>()
                .ok_or("任务管理器未初始化")?
                .inner()
                .clone();
            let kind = data.get("type").and_then(|v| v.as_str()).unwrap_or("mod");
            let platform = data
                .get("platform")
                .and_then(|v| v.as_str())
                .unwrap_or("modrinth")
                .to_string();
            let proj_id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少项目 ID")?.to_string();
            let ver_id = data
                .get("versionId")
                .and_then(|v| v.as_str())
                .ok_or("缺少版本 ID")?
                .to_string();
            let label: String = data
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("资源")
                .chars()
                .take(80)
                .collect();

            if kind == "modpack" {
                let dir_id = data.get("dirId").and_then(|v| v.as_str()).map(String::from);
                let (data_root, prefer_mirror, threads, default_java, target_dir, reuse_roots) = {
                    let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                    let tdir = dir_id.and_then(|did| {
                        g.stored
                            .settings
                            .game_dirs
                            .iter()
                            .find(|d| d.id == did)
                            .map(|d| (d.id.clone(), d.label.clone(), PathBuf::from(&d.path)))
                    });
                    let mut reuse = Vec::new();
                    if let Ok(appdata) = std::env::var("APPDATA") {
                        reuse.push(PathBuf::from(appdata).join(".minecraft"));
                    }
                    for d in &g.stored.settings.game_dirs {
                        reuse.push(PathBuf::from(&d.path));
                    }
                    (
                        g.data_root.clone(),
                        g.stored.settings.source == "mirror",
                        g.stored.settings.threads as usize,
                        g.stored.settings.java.clone(),
                        tdir,
                        reuse,
                    )
                };
                let inst_id = uuid::Uuid::new_v4().to_string();
                let state_ref = Arc::clone(&state_arc);
                let app_ref = app.clone();
                let run_ref = Arc::clone(&running);

                let task_id = job_mgr.add(
                    format!("安装 {label}"),
                    Some(format!("pack/{platform}/{ver_id}")),
                    Some(jobs::JobPackMeta {
                        name: label.clone(),
                        format: platform.clone(),
                        action: "online".into(),
                    }),
                    Arc::new(move |job_handle| {
                        let platform = platform.clone();
                        let proj_id = proj_id.clone();
                        let ver_id = ver_id.clone();
                        let label = label.clone();
                        let inst_id = inst_id.clone();
                        let data_root = data_root.clone();
                        let target_dir = target_dir.clone();
                        let reuse_roots = reuse_roots.clone();
                        let default_java = default_java.clone();
                        let state_ref = Arc::clone(&state_ref);
                        let app_ref = app_ref.clone();
                        let run_ref = Arc::clone(&run_ref);
                        Box::pin(async move {
                            let installed = content::install_online_modpack(
                                &platform,
                                &proj_id,
                                &ver_id,
                                &label,
                                &inst_id,
                                &data_root,
                                target_dir.as_ref().map(|(_, _, p)| p.as_path()),
                                &reuse_roots,
                                prefer_mirror,
                                threads,
                                &default_java,
                                &job_handle,
                            )
                            .await?;
                            {
                                let mut g = state_ref.lock().map_err(|_| "状态锁异常".to_string())?;
                                g.stored.instances.push(InstanceRecord {
                                    id: inst_id.clone(),
                                    name: installed.name,
                                    version: installed.version,
                                    loader: installed.loader,
                                    loader_version: installed.loader_version,
                                    version_id: installed.profile,
                                    directory: installed.game_dir.to_string_lossy().to_string(),
                                    mc_root: installed.mc_root.to_string_lossy().to_string(),
                                    java: None,
                                    memory: None,
                                    isolation: Some(true),
                                    jvm: None,
                                    game_args: None,
                                    join_server: None,
                                    played: None,
                                    playtime_ms: 0,
                                    external: false,
                                    dir_id: target_dir.as_ref().map(|(id, _, _)| id.clone()),
                                    dir_label: target_dir.as_ref().map(|(_, lbl, _)| lbl.clone()),
                                    pack: Some(pack_update::PackOrigin {
                                        format: installed.format,
                                        platform: Some(platform.clone()),
                                        project: Some(proj_id.clone()),
                                        release_id: Some(ver_id.clone()),
                                        release: installed.release,
                                    }),
                                    pack_backup: None,
                                    pack_recovery_needed: false,
                                });
                                g.stored.selected = Some(inst_id.clone());
                                g.sequence += 1;
                                let _ = g.save();
                            }
                            push_snapshot(&app_ref, &state_ref, &run_ref);
                            Ok(Some(inst_id))
                        })
                    }),
                );
                return Ok(Value::String(task_id));
            }

            // Regular resource (mod, resourcepack, shader, datapack)
            let inst_id = data
                .get("instance")
                .and_then(|v| v.as_str())
                .ok_or("请先选择目标实例")?
                .to_string();
            if running.is_running(&inst_id) {
                return Err("请先退出游戏后再安装资源".into());
            }
            let (game_dir, prefer_mirror) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = g.find_instance(&inst_id).ok_or("找不到目标实例")?;
                (
                    PathBuf::from(&inst.directory),
                    g.stored.settings.source == "mirror",
                )
            };
            let payload_clone = data.clone();
            let task_id = job_mgr.add(
                format!("下载 {label}"),
                Some(format!("project/{platform}/{ver_id}/{inst_id}")),
                None,
                Arc::new(move |job_handle| {
                    let payload_clone = payload_clone.clone();
                    let game_dir = game_dir.clone();
                    Box::pin(async move {
                        content::install_resource(
                            &payload_clone,
                            &game_dir,
                            prefer_mirror,
                            &job_handle,
                        )
                        .await?;
                        Ok(None)
                    })
                }),
            );
            Ok(Value::String(task_id))
        }
        "files" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            let kind = data
                .get("type")
                .and_then(|v| v.as_str())
                .ok_or("缺少文件类型")?
                .to_string();
            let (game_dir, data_root) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = g.find_instance(id).ok_or("找不到指定实例")?;
                (PathBuf::from(inst.directory), g.data_root.clone())
            };
            let out = tokio::task::spawn_blocking(move || -> Result<Value, String> {
                let list = content::list_instance_files(&game_dir, &kind)?;
                if kind == "mod" {
                    let mods_dir = game_dir.join("mods");
                    Ok(Value::Array(content::attach_cached_mod_metadata(
                        &mods_dir,
                        &list,
                        &data_root,
                    )))
                } else {
                    Ok(serde_json::to_value(list).unwrap_or(json!([])))
                }
            })
            .await
            .map_err(|e| format!("读取文件列表异常：{e}"))??;
            Ok(out)
        }
        "modMetadata" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            let (game_dir, data_root) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = g.find_instance(id).ok_or("找不到指定实例")?;
                (PathBuf::from(inst.directory), g.data_root.clone())
            };
            let out = tokio::task::spawn_blocking(move || -> Result<Vec<Value>, String> {
                let list = content::list_instance_files(&game_dir, "mod")?;
                let mods_dir = game_dir.join("mods");
                Ok(content::read_mod_jar_metadata_cached(&mods_dir, &list, &data_root))
            })
            .await
            .map_err(|e| format!("解析模组元数据异常：{e}"))??;
            Ok(Value::Array(out))
        }
        "fileArtwork" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            let kind = data
                .get("type")
                .and_then(|v| v.as_str())
                .unwrap_or("mod")
                .to_string();
            let name = data
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let (game_dir, data_root, prefer_mirror) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = g.find_instance(id).ok_or("找不到指定实例")?;
                (
                    PathBuf::from(inst.directory),
                    g.data_root.clone(),
                    g.stored.settings.source != "official",
                )
            };
            let sub = content::subfolder_for_type(&kind)?;
            let target_path = game_dir.join(sub).join(&name);
            let target_for_local = target_path.clone();
            let kind_for_local = kind.clone();
            let mut art = tokio::task::spawn_blocking(move || {
                content::read_archive_artwork(&target_for_local, &kind_for_local)
            })
            .await
            .unwrap_or_default();
            if art.is_empty() && matches!(kind.as_str(), "mod" | "resourcepack" | "shader") {
                art = content::resolve_remote_file_artwork(&target_path, &kind, &data_root, prefer_mirror).await;
            }
            Ok(Value::String(art))
        }
        "instanceArtwork" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            let (game_dir, version_dir) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = g.find_instance(id).ok_or("找不到指定实例")?;
                let gd = PathBuf::from(&inst.directory);
                let vd = if !inst.mc_root.is_empty() && !inst.version_id.is_empty() {
                    Some(
                        PathBuf::from(&inst.mc_root)
                            .join("versions")
                            .join(&inst.version_id),
                    )
                } else {
                    None
                };
                (gd, vd)
            };
            let art = tokio::task::spawn_blocking(move || {
                let mut found = content::read_instance_artwork(&game_dir);
                if found.is_empty() {
                    if let Some(vd) = version_dir {
                        if vd != game_dir {
                            found = content::read_instance_artwork(&vd);
                        }
                    }
                }
                found
            })
            .await
            .unwrap_or_default();
            Ok(Value::String(art))
        }
        "taskArtwork" => Ok(Value::String(String::new())),
        "addFiles" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            let kind = data.get("type").and_then(|v| v.as_str()).ok_or("缺少文件类型")?;
            if running.is_running(id) {
                return Err("请先退出游戏".into());
            }
            let ext = match kind {
                "mod" => "jar",
                "resourcepack" | "shader" => "zip",
                _ => return Err("未知文件类型".into()),
            };
            let game_dir = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = g.find_instance(id).ok_or("找不到指定实例")?;
                PathBuf::from(inst.directory)
            };
            let picked = rfd::FileDialog::new()
                .set_title(if kind == "mod" { "选择 Mod 文件" } else { "选择资源包/光影" })
                .add_filter("资源文件", &[ext])
                .pick_files()
                .unwrap_or_default();
            if picked.is_empty() {
                return Ok(json!(0));
            }
            let dest_dir = game_dir.join(content::subfolder_for_type(kind)?);
            fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
            let mut count = 0usize;
            for src in picked {
                if let Some(fname) = src.file_name().and_then(|s| s.to_str()) {
                    let target = dest_dir.join(fname);
                    if target.exists() || dest_dir.join(format!("{fname}.disabled")).exists() {
                        return Err(format!("已有同名文件：{fname}"));
                    }
                    fs::copy(&src, &target).map_err(|e| format!("复制文件失败: {e}"))?;
                    count += 1;
                }
            }
            Ok(json!(count))
        }
        "enableFile" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            let kind = data.get("type").and_then(|v| v.as_str()).ok_or("缺少文件类型")?;
            let name = data.get("name").and_then(|v| v.as_str()).ok_or("缺少文件名")?;
            let enabled = data.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
            if running.is_running(id) {
                return Err("请先退出游戏".into());
            }
            let game_dir = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = g.find_instance(id).ok_or("找不到指定实例")?;
                PathBuf::from(inst.directory)
            };
            content::enable_instance_file(&game_dir, kind, name, enabled)?;
            Ok(json!({ "ok": true }))
        }
        "deleteFile" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            let kind = data.get("type").and_then(|v| v.as_str()).ok_or("缺少文件类型")?;
            let name = data.get("name").and_then(|v| v.as_str()).ok_or("缺少文件名")?;
            if running.is_running(id) {
                return Err("请先退出游戏".into());
            }
            let game_dir = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = g.find_instance(id).ok_or("找不到指定实例")?;
                PathBuf::from(inst.directory)
            };
            content::delete_instance_file(&game_dir, kind, name)?;
            Ok(json!({ "ok": true }))
        }
        "exportPack" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            let include_saves = data
                .get("includeSaves")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if running.is_running(id) {
                return Err("请先退出游戏".into());
            }
            let (name, game_dir) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = g.find_instance(id).ok_or("找不到指定实例")?;
                (inst.name, PathBuf::from(inst.directory))
            };
            let clean_name: String = name
                .chars()
                .map(|c| if "<>:\"/\\|?*".contains(c) { '_' } else { c })
                .collect();
            let picked = rfd::FileDialog::new()
                .set_title("导出实例压缩包")
                .set_file_name(format!("{clean_name}.zip"))
                .add_filter("ZIP 压缩包", &["zip"])
                .save_file();
            let Some(out_path) = picked else {
                return Ok(Value::Bool(false));
            };
            content::export_instance_zip(&game_dir, &out_path, include_saves)?;
            Ok(Value::Bool(true))
        }
        "pickPacks" | "inspectPacks" => {
            let paths: Vec<PathBuf> = if action == "pickPacks" {
                rfd::FileDialog::new()
                    .set_title("选择整合包文件")
                    .add_filter("整合包", &["mrpack", "zip"])
                    .pick_files()
                    .unwrap_or_default()
            } else {
                data.get("paths")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|x| x.as_str().map(PathBuf::from))
                            .collect()
                    })
                    .unwrap_or_default()
            };
            let existing_instances: Vec<InstanceRecord> = state_arc
                .lock()
                .map(|g| g.stored.instances.clone())
                .unwrap_or_default();
            let existing_names: HashSet<String> = existing_instances
                .iter()
                .map(|i| i.name.to_ascii_lowercase())
                .collect();

            let mut results = Vec::new();
            let mut previews_to_store = Vec::new();
            for p in paths {
                let file_label = p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("整合包")
                    .to_string();
                match content::inspect_pack_file(&p) {
                    Ok(mut meta) => {
                        if let Some(pid) = meta.get("id").and_then(|v| v.as_str()) {
                            previews_to_store.push((pid.to_string(), p.clone()));
                        }
                        let base_name = meta
                            .get("name")
                            .and_then(|v| v.as_str())
                            .unwrap_or("整合包")
                            .to_string();
                        let fmt = meta
                            .get("format")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let conflict = existing_names.contains(&base_name.to_ascii_lowercase());
                        let mut suggested = base_name.clone();
                        if conflict {
                            let mut n = 2usize;
                            while existing_names.contains(&format!("{base_name} ({n})").to_ascii_lowercase()) {
                                n += 1;
                            }
                            suggested = format!("{base_name} ({n})");
                        }
                        let targets: Vec<Value> = existing_instances
                            .iter()
                            .filter(|inst| {
                                !running.is_running(&inst.id)
                                    && inst.isolation != Some(false)
                                    && !inst.external
                                    && inst
                                        .pack
                                        .as_ref()
                                        .map(|pk| pk.format.eq_ignore_ascii_case(&fmt))
                                        .unwrap_or(false)
                            })
                            .map(|inst| {
                                json!({
                                    "id": inst.id,
                                    "name": inst.name,
                                    "version": inst.version,
                                    "loader": inst.loader,
                                    "release": inst.pack.as_ref().and_then(|pk| pk.release.clone()),
                                })
                            })
                            .collect();
                        if let Some(obj) = meta.as_object_mut() {
                            obj.insert("label".into(), json!(file_label));
                            obj.insert("suggested".into(), json!(suggested));
                            obj.insert("conflict".into(), json!(conflict));
                            obj.insert("verified".into(), json!(false));
                            obj.insert("targets".into(), json!(targets));
                        }
                        results.push(meta);
                    }
                    Err(err) => {
                        results.push(json!({
                            "label": file_label,
                            "path": p.to_string_lossy(),
                            "error": err,
                        }));
                    }
                }
            }
            if !previews_to_store.is_empty() {
                if let Ok(mut g) = state_arc.lock() {
                    for (pid, p) in previews_to_store {
                        g.local_pack_previews.insert(pid, p);
                    }
                }
            }
            Ok(Value::Array(results))
        }
        "discardPacks" => {
            if let Some(ids) = data.get("ids").and_then(|v| v.as_array()) {
                if let Ok(mut g) = state_arc.lock() {
                    for id in ids.iter().filter_map(|v| v.as_str()) {
                        g.local_pack_previews.remove(id);
                    }
                }
            }
            Ok(json!({ "ok": true }))
        }
        "importPacks" => {
            let job_mgr = app
                .try_state::<JobManager>()
                .ok_or("任务管理器未初始化")?
                .inner()
                .clone();
            let broker = app
                .try_state::<pack_update::PackReviewBroker>()
                .ok_or("更新审核器未初始化")?
                .inner()
                .clone();
            let selections = data
                .get("selections")
                .and_then(|v| v.as_array())
                .ok_or("整合包选择无效")?;
            let mut results = Vec::new();
            for sel in selections {
                let preview_id = sel.get("id").and_then(|v| v.as_str()).unwrap_or("");
                let mode = sel.get("action").and_then(|v| v.as_str()).unwrap_or("new");
                let target_inst_id = sel
                    .get("target")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty() && *s != "new")
                    .map(String::from);
                let name = sel
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("整合包")
                    .trim()
                    .to_string();
                let dir_id = sel.get("dirId").and_then(|v| v.as_str()).map(String::from);
                let extracted = {
                    let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                    let path = g.local_pack_previews.get(preview_id).cloned();
                    let tdir = dir_id.and_then(|did| {
                        g.stored
                            .settings
                            .game_dirs
                            .iter()
                            .find(|d| d.id == did)
                            .map(|d| (d.id.clone(), d.label.clone(), PathBuf::from(&d.path)))
                    });
                    let mut reuse = Vec::new();
                    if let Ok(appdata) = std::env::var("APPDATA") {
                        reuse.push(PathBuf::from(appdata).join(".minecraft"));
                    }
                    for d in &g.stored.settings.game_dirs {
                        reuse.push(PathBuf::from(&d.path));
                    }
                    (
                        path,
                        g.data_root.clone(),
                        g.stored.settings.source == "mirror",
                        g.stored.settings.threads as usize,
                        g.stored.settings.java.clone(),
                        tdir,
                        reuse,
                    )
                };
                let (Some(pack_path), data_root, prefer_mirror, threads, default_java, target_dir, reuse_roots) =
                    extracted
                else {
                    results.push(json!({ "id": preview_id, "error": "该预览已失效，请重新选择文件" }));
                    continue;
                };

                if mode == "update" {
                    let Some(existing_id) = target_inst_id else {
                        results.push(json!({ "id": preview_id, "error": "请选择要更新的目标实例" }));
                        continue;
                    };
                    if running.is_running(&existing_id) {
                        results.push(json!({ "id": preview_id, "error": "目标实例正在运行，请先退出游戏" }));
                        continue;
                    }
                    let target_inst = {
                        let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                        g.stored.instances.iter().find(|i| i.id == existing_id).cloned()
                    };
                    let Some(inst) = target_inst else {
                        results.push(json!({ "id": preview_id, "error": "找不到目标实例" }));
                        continue;
                    };
                    let state_ref = Arc::clone(&state_arc);
                    let app_ref = app.clone();
                    let run_ref = Arc::clone(&running);
                    let broker_ref = broker.clone();
                    let inst_name = inst.name.clone();
                    let task_id = job_mgr.add(
                        format!("更新 {inst_name}"),
                        Some(format!("pack-update/{existing_id}")),
                        Some(jobs::JobPackMeta {
                            name: inst_name.clone(),
                            format: "local".into(),
                            action: "update".into(),
                        }),
                        Arc::new(move |job_handle| {
                            let pack_path = pack_path.clone();
                            let inst = inst.clone();
                            let data_root = data_root.clone();
                            let reuse_roots = reuse_roots.clone();
                            let default_java = default_java.clone();
                            let state_ref = Arc::clone(&state_ref);
                            let app_ref = app_ref.clone();
                            let run_ref = Arc::clone(&run_ref);
                            let broker_ref = broker_ref.clone();
                            Box::pin(async move {
                                let game_dir = PathBuf::from(&inst.directory);
                                let mc_root = PathBuf::from(&inst.mc_root);
                                let target_root = inst.dir_id.as_ref().map(|_| mc_root.clone());
                                let upgraded = pack_update::run_in_place_pack_upgrade(
                                    &inst.id,
                                    &game_dir,
                                    &mc_root,
                                    target_root.as_deref(),
                                    &inst.version,
                                    &inst.loader,
                                    &inst.loader_version,
                                    &inst.version_id,
                                    inst.pack.as_ref().and_then(|p| p.release.clone()),
                                    inst.pack.as_ref().and_then(|p| p.release_id.clone()),
                                    &pack_path,
                                    None,
                                    None,
                                    &data_root,
                                    &reuse_roots,
                                    prefer_mirror,
                                    threads,
                                    &default_java,
                                    &broker_ref,
                                    &job_handle,
                                )
                                .await?;
                                {
                                    let mut g = state_ref.lock().map_err(|_| "状态锁异常".to_string())?;
                                    if let Some(row) = g.stored.instances.iter_mut().find(|i| i.id == inst.id) {
                                        row.version = upgraded.version;
                                        row.loader = upgraded.loader;
                                        row.loader_version = upgraded.loader_version;
                                        row.version_id = upgraded.profile;
                                        if let Some(ref mut pk) = row.pack {
                                            pk.release = upgraded.release;
                                            pk.release_id = None;
                                        }
                                        row.pack_backup = Some(upgraded.backup);
                                    }
                                    g.pack_updates.remove(&inst.id);
                                    g.sequence += 1;
                                    let _ = g.save();
                                }
                                push_snapshot(&app_ref, &state_ref, &run_ref);
                                Ok(Some(inst.id))
                            })
                        }),
                    );
                    results.push(json!({ "id": preview_id, "task": task_id }));
                    continue;
                }

                let inst_id = uuid::Uuid::new_v4().to_string();
                let state_ref = Arc::clone(&state_arc);
                let app_ref = app.clone();
                let run_ref = Arc::clone(&running);
                let task_id = job_mgr.add(
                    format!("导入 {name}"),
                    Some(format!("local-pack/{preview_id}")),
                    Some(jobs::JobPackMeta {
                        name: name.clone(),
                        format: "local".into(),
                        action: "new".into(),
                    }),
                    Arc::new(move |job_handle| {
                        let pack_path = pack_path.clone();
                        let name = name.clone();
                        let inst_id = inst_id.clone();
                        let data_root = data_root.clone();
                        let target_dir = target_dir.clone();
                        let reuse_roots = reuse_roots.clone();
                        let default_java = default_java.clone();
                        let state_ref = Arc::clone(&state_ref);
                        let app_ref = app_ref.clone();
                        let run_ref = Arc::clone(&run_ref);
                        Box::pin(async move {
                            let installed = content::install_pack_archive(
                                &pack_path,
                                &name,
                                &inst_id,
                                &data_root,
                                target_dir.as_ref().map(|(_, _, p)| p.as_path()),
                                &reuse_roots,
                                prefer_mirror,
                                threads,
                                &default_java,
                                &job_handle,
                            )
                            .await?;
                            {
                                let mut g = state_ref.lock().map_err(|_| "状态锁异常".to_string())?;
                                g.stored.instances.push(InstanceRecord {
                                    id: inst_id.clone(),
                                    name: installed.name,
                                    version: installed.version,
                                    loader: installed.loader,
                                    loader_version: installed.loader_version,
                                    version_id: installed.profile,
                                    directory: installed.game_dir.to_string_lossy().to_string(),
                                    mc_root: installed.mc_root.to_string_lossy().to_string(),
                                    java: None,
                                    memory: None,
                                    isolation: Some(true),
                                    jvm: None,
                                    game_args: None,
                                    join_server: None,
                                    played: None,
                                    playtime_ms: 0,
                                    external: false,
                                    dir_id: target_dir.as_ref().map(|(id, _, _)| id.clone()),
                                    dir_label: target_dir.as_ref().map(|(_, lbl, _)| lbl.clone()),
                                    pack: Some(pack_update::PackOrigin {
                                        format: installed.format,
                                        platform: None,
                                        project: None,
                                        release_id: None,
                                        release: installed.release,
                                    }),
                                    pack_backup: None,
                                    pack_recovery_needed: false,
                                });
                                g.stored.selected = Some(inst_id.clone());
                                g.sequence += 1;
                                let _ = g.save();
                            }
                            push_snapshot(&app_ref, &state_ref, &run_ref);
                            Ok(Some(inst_id))
                        })
                    }),
                );
                results.push(json!({ "id": preview_id, "task": task_id }));
            }
            Ok(Value::Array(results))
        }
        "packVersions" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            let (platform, project, prefer_mirror) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = g.find_instance(id).ok_or("找不到指定实例")?;
                let pk = inst.pack.ok_or("该实例未关联线上整合包项目")?;
                let platform = pk.platform.ok_or("该整合包缺少来源平台信息")?;
                let project = pk.project.ok_or("该整合包缺少项目 ID")?;
                (platform, project, g.stored.settings.source == "mirror")
            };
            pack_update::fetch_pack_versions(&platform, &project, prefer_mirror).await
        }
        "packRelease" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            let version_id = data.get("version").and_then(|v| v.as_str()).ok_or("缺少发布版本 ID")?;
            let (platform, project, prefer_mirror) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = g.find_instance(id).ok_or("找不到指定实例")?;
                let pk = inst.pack.ok_or("该实例未关联线上整合包项目")?;
                let platform = pk.platform.ok_or("该整合包缺少来源平台信息")?;
                let project = pk.project.ok_or("该整合包缺少项目 ID")?;
                (platform, project, g.stored.settings.source == "mirror")
            };
            pack_update::fetch_pack_release(&platform, &project, version_id, prefer_mirror).await
        }
        "confirmPackUpdate" => {
            let job_id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少任务 ID")?;
            let revision = data.get("revision").and_then(|v| v.as_str()).ok_or("缺少更新修订号")?;
            let use_new: Vec<String> = data
                .get("useNew")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                .unwrap_or_default();
            let broker = app
                .try_state::<pack_update::PackReviewBroker>()
                .ok_or("更新审核器未初始化")?;
            broker.confirm(job_id, revision, use_new)?;
            Ok(json!({ "ok": true }))
        }
        "changePackVersion" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?.to_string();
            let ver_id = data.get("version").and_then(|v| v.as_str()).ok_or("缺少目标版本 ID")?.to_string();
            let separate = data.get("separate").and_then(|v| v.as_bool()).unwrap_or(false);
            if !separate && running.is_running(&id) {
                return Err("请先退出正在运行的游戏后再更新整合包".into());
            }
            let job_mgr = app
                .try_state::<JobManager>()
                .ok_or("任务管理器未初始化")?
                .inner()
                .clone();
            let broker = app
                .try_state::<pack_update::PackReviewBroker>()
                .ok_or("更新审核器未初始化")?
                .inner()
                .clone();
            let (inst, platform, project, data_root, prefer_mirror, threads, default_java, reuse_roots) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = g.stored.instances.iter().find(|i| i.id == id).cloned().ok_or("找不到目标实例")?;
                let pk = inst.pack.clone().ok_or("该实例未关联线上整合包项目")?;
                let platform = pk.platform.ok_or("缺少平台信息")?;
                let project = pk.project.ok_or("缺少项目 ID")?;
                let mut reuse = Vec::new();
                if let Ok(appdata) = std::env::var("APPDATA") {
                    reuse.push(PathBuf::from(appdata).join(".minecraft"));
                }
                for d in &g.stored.settings.game_dirs {
                    reuse.push(PathBuf::from(&d.path));
                }
                (
                    inst,
                    platform,
                    project,
                    g.data_root.clone(),
                    g.stored.settings.source == "mirror",
                    g.stored.settings.threads as usize,
                    g.stored.settings.java.clone(),
                    reuse,
                )
            };

            let state_ref = Arc::clone(&state_arc);
            let app_ref = app.clone();
            let run_ref = Arc::clone(&running);

            if separate {
                let new_inst_id = uuid::Uuid::new_v4().to_string();
                let new_name = format!("{} (新版)", inst.name);
                let task_id = job_mgr.add(
                    format!("安装 {new_name}"),
                    Some(format!("pack-separate/{project}/{ver_id}")),
                    Some(jobs::JobPackMeta {
                        name: new_name.clone(),
                        format: platform.clone(),
                        action: "new".into(),
                    }),
                    Arc::new(move |job_handle| {
                        let platform = platform.clone();
                        let project = project.clone();
                        let ver_id = ver_id.clone();
                        let new_name = new_name.clone();
                        let new_inst_id = new_inst_id.clone();
                        let data_root = data_root.clone();
                        let reuse_roots = reuse_roots.clone();
                        let default_java = default_java.clone();
                        let state_ref = Arc::clone(&state_ref);
                        let app_ref = app_ref.clone();
                        let run_ref = Arc::clone(&run_ref);
                        Box::pin(async move {
                            let installed = content::install_online_modpack(
                                &platform,
                                &project,
                                &ver_id,
                                &new_name,
                                &new_inst_id,
                                &data_root,
                                None,
                                &reuse_roots,
                                prefer_mirror,
                                threads,
                                &default_java,
                                &job_handle,
                            )
                            .await?;
                            {
                                let mut g = state_ref.lock().map_err(|_| "状态锁异常".to_string())?;
                                g.stored.instances.push(InstanceRecord {
                                    id: new_inst_id.clone(),
                                    name: installed.name,
                                    version: installed.version,
                                    loader: installed.loader,
                                    loader_version: installed.loader_version,
                                    version_id: installed.profile,
                                    directory: installed.game_dir.to_string_lossy().to_string(),
                                    mc_root: installed.mc_root.to_string_lossy().to_string(),
                                    java: None,
                                    memory: None,
                                    isolation: Some(true),
                                    jvm: None,
                                    game_args: None,
                                    join_server: None,
                                    played: None,
                                    playtime_ms: 0,
                                    external: false,
                                    dir_id: None,
                                    dir_label: None,
                                    pack: Some(pack_update::PackOrigin {
                                        format: installed.format,
                                        platform: Some(platform),
                                        project: Some(project),
                                        release_id: Some(ver_id),
                                        release: installed.release,
                                    }),
                                    pack_backup: None,
                                    pack_recovery_needed: false,
                                });
                                g.stored.selected = Some(new_inst_id.clone());
                                g.sequence += 1;
                                let _ = g.save();
                            }
                            push_snapshot(&app_ref, &state_ref, &run_ref);
                            Ok(Some(new_inst_id))
                        })
                    }),
                );
                return Ok(Value::String(task_id));
            }

            let inst_name = inst.name.clone();
            let task_id = job_mgr.add(
                format!("更新 {inst_name}"),
                Some(format!("pack-update/{id}")),
                Some(jobs::JobPackMeta {
                    name: inst_name.clone(),
                    format: platform.clone(),
                    action: "update".into(),
                }),
                Arc::new(move |job_handle| {
                    let platform = platform.clone();
                    let project = project.clone();
                    let ver_id = ver_id.clone();
                    let inst = inst.clone();
                    let data_root = data_root.clone();
                    let reuse_roots = reuse_roots.clone();
                    let default_java = default_java.clone();
                    let state_ref = Arc::clone(&state_ref);
                    let app_ref = app_ref.clone();
                    let run_ref = Arc::clone(&run_ref);
                    let broker = broker.clone();
                    Box::pin(async move {
                        let (archive_path, release_num) = content::download_online_pack_archive(
                            &platform,
                            &project,
                            &ver_id,
                            &data_root,
                            prefer_mirror,
                            &job_handle,
                        )
                        .await?;
                        let game_dir = PathBuf::from(&inst.directory);
                        let mc_root = PathBuf::from(&inst.mc_root);
                        let target_root = inst.dir_id.as_ref().map(|_| mc_root.clone());
                        let upgraded = pack_update::run_in_place_pack_upgrade(
                            &inst.id,
                            &game_dir,
                            &mc_root,
                            target_root.as_deref(),
                            &inst.version,
                            &inst.loader,
                            &inst.loader_version,
                            &inst.version_id,
                            inst.pack.as_ref().and_then(|p| p.release.clone()),
                            inst.pack.as_ref().and_then(|p| p.release_id.clone()),
                            &archive_path,
                            release_num,
                            Some(ver_id.clone()),
                            &data_root,
                            &reuse_roots,
                            prefer_mirror,
                            threads,
                            &default_java,
                            &broker,
                            &job_handle,
                        )
                        .await?;
                        {
                            let mut g = state_ref.lock().map_err(|_| "状态锁异常".to_string())?;
                            if let Some(row) = g.stored.instances.iter_mut().find(|i| i.id == inst.id) {
                                row.version = upgraded.version;
                                row.loader = upgraded.loader;
                                row.loader_version = upgraded.loader_version;
                                row.version_id = upgraded.profile;
                                if let Some(ref mut pk) = row.pack {
                                    pk.release = upgraded.release;
                                    pk.release_id = Some(ver_id);
                                }
                                row.pack_backup = Some(upgraded.backup);
                            }
                            g.pack_updates.remove(&inst.id);
                            g.sequence += 1;
                            let _ = g.save();
                        }
                        push_snapshot(&app_ref, &state_ref, &run_ref);
                        Ok(Some(inst.id))
                    })
                }),
            );
            Ok(Value::String(task_id))
        }
        "restorePack" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?.to_string();
            if running.is_running(&id) {
                return Err("请先退出正在运行的游戏后再恢复备份".into());
            }
            let job_mgr = app
                .try_state::<JobManager>()
                .ok_or("任务管理器未初始化")?
                .inner()
                .clone();
            let (inst, backup, data_root) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = g.stored.instances.iter().find(|i| i.id == id).cloned().ok_or("找不到指定实例")?;
                let backup = inst.pack_backup.clone().ok_or("该实例没有可恢复的整合包备份")?;
                (inst, backup, g.data_root.clone())
            };
            let state_ref = Arc::clone(&state_arc);
            let app_ref = app.clone();
            let run_ref = Arc::clone(&running);
            let inst_name = inst.name.clone();
            let task_id = job_mgr.add(
                format!("恢复备份 {inst_name}"),
                Some(format!("pack-restore/{id}")),
                Some(jobs::JobPackMeta {
                    name: inst_name.clone(),
                    format: "backup".into(),
                    action: "restore".into(),
                }),
                Arc::new(move |job_handle| {
                    let inst = inst.clone();
                    let backup = backup.clone();
                    let data_root = data_root.clone();
                    let state_ref = Arc::clone(&state_ref);
                    let app_ref = app_ref.clone();
                    let run_ref = Arc::clone(&run_ref);
                    Box::pin(async move {
                        job_handle.report_percent("正在恢复整合包备份", 35, 0, None);
                        let game_dir = PathBuf::from(&inst.directory);
                        let swapped = pack_update::restore_pack_backup(
                            &data_root,
                            &inst.id,
                            &game_dir,
                            &backup,
                            inst.pack.as_ref().and_then(|p| p.release.clone()),
                            inst.pack.as_ref().and_then(|p| p.release_id.clone()),
                            &inst.version,
                            &inst.loader,
                            &inst.loader_version,
                            &inst.version_id,
                        )?;
                        {
                            let mut g = state_ref.lock().map_err(|_| "状态锁异常".to_string())?;
                            if let Some(row) = g.stored.instances.iter_mut().find(|i| i.id == inst.id) {
                                row.version = backup.version.clone();
                                if !backup.loader.is_empty() {
                                    row.loader = backup.loader.clone();
                                }
                                if !backup.loader_version.is_empty() {
                                    row.loader_version = backup.loader_version.clone();
                                }
                                if !backup.version_id.is_empty() {
                                    row.version_id = backup.version_id.clone();
                                }
                                if let Some(ref mut pk) = row.pack {
                                    pk.release = backup.release.clone();
                                    pk.release_id = backup.release_id.clone();
                                }
                                row.pack_backup = Some(swapped);
                            }
                            g.sequence += 1;
                            let _ = g.save();
                        }
                        job_handle.report_percent("备份已恢复", 100, 0, Some(0));
                        push_snapshot(&app_ref, &state_ref, &run_ref);
                        Ok(Some(inst.id))
                    })
                }),
            );
            Ok(Value::String(task_id))
        }
        "serverOverview" => {
            let instances = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                g.all_instances()
            };
            let mut out = Vec::new();
            for inst in instances {
                let locked = running.is_running(&inst.id);
                let dir = PathBuf::from(&inst.directory);
                match nbt::read_servers(&dir) {
                    Ok(view) => out.push(json!({
                        "id": inst.id,
                        "name": inst.name,
                        "version": inst.version,
                        "loader": inst.loader,
                        "locked": locked,
                        "revision": view.revision,
                        "servers": view.servers,
                    })),
                    Err(e) => out.push(json!({
                        "id": inst.id,
                        "name": inst.name,
                        "version": inst.version,
                        "loader": inst.loader,
                        "locked": locked,
                        "revision": "",
                        "servers": [],
                        "error": e,
                    })),
                }
            }
            Ok(Value::Array(out))
        }
        "editInstanceServers" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            if running.is_running(id) {
                return Err("请先退出游戏后再编辑服务器列表".into());
            }
            let game_dir = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = g.find_instance(id).ok_or("找不到指定实例")?;
                PathBuf::from(inst.directory)
            };
            let req: nbt::ServerChangeRequest =
                serde_json::from_value(data).map_err(|e| format!("服务器编辑参数无效: {e}"))?;
            let view = nbt::change_servers(&game_dir, &req)?;
            Ok(serde_json::to_value(view).unwrap_or(Value::Null))
        }
        "recentPlay" => {
            let instances = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                g.all_instances()
            };
            let mut sorted: Vec<_> = instances
                .into_iter()
                .filter(|i| i.played.is_some())
                .collect();
            sorted.sort_by(|a, b| b.played.cmp(&a.played));
            for inst in sorted {
                let worlds = list_worlds_in_dir(Path::new(&inst.directory));
                if let Some(w) = worlds.first() {
                    if let Some(wid) = w.get("id").and_then(|v| v.as_str()) {
                        return Ok(json!({
                            "kind": "world",
                            "target": wid,
                            "name": wid,
                            "instance": inst.id,
                        }));
                    }
                }
            }
            Ok(Value::Null)
        }
        "searchPublicServers" => content::search_public_servers(&data).await,
        "publicServerDetails" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少服务器 ID")?;
            let prefer_mirror = state_arc
                .lock()
                .map(|g| g.stored.settings.source == "mirror")
                .unwrap_or(false);
            content::public_server_details(id, prefer_mirror).await
        }
        "openPublicServerPage" => {
            let url = data.get("url").and_then(|v| v.as_str()).unwrap_or("");
            if !url.starts_with("https://modrinth.com/server/") {
                return Err("服务器网页链接无效".into());
            }
            open::that(url).map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
        "installPublicServer" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少服务器 ID")?;
            let prefer_mirror = state_arc
                .lock()
                .map(|g| g.stored.settings.source == "mirror")
                .unwrap_or(false);
            let details = content::public_server_details(id, prefer_mirror).await?;
            let srv_name = details
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("公开服务器")
                .to_string();
            let version = details
                .get("version")
                .and_then(|v| v.as_str())
                .ok_or("服务器缺少兼容版本")?
                .to_string();
            let address = details
                .get("address")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let job_mgr = app
                .try_state::<JobManager>()
                .ok_or("任务管理器未初始化")?
                .inner()
                .clone();
            let (data_root, threads, default_java, reuse_roots) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let mut reuse = Vec::new();
                if let Ok(appdata) = std::env::var("APPDATA") {
                    reuse.push(PathBuf::from(appdata).join(".minecraft"));
                }
                for d in &g.stored.settings.game_dirs {
                    reuse.push(PathBuf::from(&d.path));
                }
                (
                    g.data_root.clone(),
                    g.stored.settings.threads as usize,
                    g.stored.settings.java.clone(),
                    reuse,
                )
            };
            let inst_id = uuid::Uuid::new_v4().to_string();
            let state_ref = Arc::clone(&state_arc);
            let app_ref = app.clone();
            let run_ref = Arc::clone(&running);

            if let Some(pack) = details.get("pack").filter(|p| p.is_object()) {
                let proj = pack
                    .get("project")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let ver_id = pack
                    .get("version")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let task_id = job_mgr.add(
                    format!("安装 {srv_name}"),
                    Some(format!("server-pack/{address}/{ver_id}")),
                    None,
                    Arc::new(move |job_handle| {
                        let proj = proj.clone();
                        let ver_id = ver_id.clone();
                        let srv_name = srv_name.clone();
                        let address = address.clone();
                        let inst_id = inst_id.clone();
                        let data_root = data_root.clone();
                        let reuse_roots = reuse_roots.clone();
                        let default_java = default_java.clone();
                        let state_ref = Arc::clone(&state_ref);
                        let app_ref = app_ref.clone();
                        let run_ref = Arc::clone(&run_ref);
                        Box::pin(async move {
                            let installed = content::install_online_modpack(
                                "modrinth",
                                &proj,
                                &ver_id,
                                &srv_name,
                                &inst_id,
                                &data_root,
                                None,
                                &reuse_roots,
                                prefer_mirror,
                                threads,
                                &default_java,
                                &job_handle,
                            )
                            .await?;
                            let _ = nbt::change_servers(
                                &installed.game_dir,
                                &nbt::ServerChangeRequest {
                                    revision: nbt::read_servers(&installed.game_dir)
                                        .map(|v| v.revision)
                                        .unwrap_or_else(|_| "missing".into()),
                                    action: "add".into(),
                                    index: None,
                                    direction: None,
                                    name: Some(srv_name.clone()),
                                    address: Some(address.clone()),
                                    icon: None,
                                    resources: Some("ask".into()),
                                },
                            );
                            {
                                let mut g = state_ref.lock().map_err(|_| "状态锁异常".to_string())?;
                                g.stored.instances.push(InstanceRecord {
                                    id: inst_id.clone(),
                                    name: installed.name,
                                    version: installed.version,
                                    loader: installed.loader,
                                    loader_version: installed.loader_version,
                                    version_id: installed.profile,
                                    directory: installed.game_dir.to_string_lossy().to_string(),
                                    mc_root: installed.mc_root.to_string_lossy().to_string(),
                                    java: None,
                                    memory: None,
                                    isolation: Some(true),
                                    jvm: None,
                                    game_args: None,
                                    join_server: Some(address),
                                    played: None,
                                    playtime_ms: 0,
                                    external: false,
                                    dir_id: None,
                                    dir_label: None,
                                    pack: Some(pack_update::PackOrigin {
                                        format: installed.format,
                                        platform: Some("modrinth".into()),
                                        project: Some(proj.clone()),
                                        release_id: Some(ver_id.clone()),
                                        release: installed.release,
                                    }),
                                    pack_backup: None,
                                    pack_recovery_needed: false,
                                });
                                g.stored.selected = Some(inst_id.clone());
                                g.sequence += 1;
                                let _ = g.save();
                            }
                            push_snapshot(&app_ref, &state_ref, &run_ref);
                            Ok(Some(inst_id))
                        })
                    }),
                );
                return Ok(Value::String(task_id));
            }

            let task_id = job_mgr.add(
                format!("安装 {srv_name}"),
                Some(format!("install/server/{address}")),
                None,
                Arc::new(move |job_handle| {
                    let version = version.clone();
                    let srv_name = srv_name.clone();
                    let address = address.clone();
                    let inst_id = inst_id.clone();
                    let data_root = data_root.clone();
                    let reuse_roots = reuse_roots.clone();
                    let default_java = default_java.clone();
                    let state_ref = Arc::clone(&state_ref);
                    let app_ref = app_ref.clone();
                    let run_ref = Arc::clone(&run_ref);
                    Box::pin(async move {
                        let spec = InstallSpec {
                            version: version.clone(),
                            loader: "vanilla".into(),
                            loader_version: String::new(),
                            dir_path: None,
                            java_override: default_java,
                            optifine_file: None,
                        };
                        let installed = installer::install_game(
                            &spec,
                            &data_root,
                            &reuse_roots,
                            prefer_mirror,
                            threads,
                            &job_handle,
                        )
                        .await?;
                        let game_dir = data_root.join("instances").join(&inst_id);
                        let _ = fs::create_dir_all(&game_dir);
                        let _ = nbt::change_servers(
                            &game_dir,
                            &nbt::ServerChangeRequest {
                                revision: "missing".into(),
                                action: "add".into(),
                                index: None,
                                direction: None,
                                name: Some(srv_name.clone()),
                                address: Some(address.clone()),
                                icon: None,
                                resources: Some("ask".into()),
                            },
                        );
                        {
                            let mut g = state_ref.lock().map_err(|_| "状态锁异常".to_string())?;
                            g.stored.instances.push(InstanceRecord {
                                id: inst_id.clone(),
                                name: srv_name,
                                version,
                                loader: "vanilla".into(),
                                loader_version: String::new(),
                                version_id: installed.profile,
                                directory: game_dir.to_string_lossy().to_string(),
                                mc_root: data_root.join("runtime").to_string_lossy().to_string(),
                                java: None,
                                memory: None,
                                isolation: Some(true),
                                jvm: None,
                                game_args: None,
                                join_server: Some(address),
                                played: None,
                                playtime_ms: 0,
                                external: false,
                                dir_id: None,
                                dir_label: None,
                                pack: None,
                                pack_backup: None,
                                pack_recovery_needed: false,
                            });
                            g.stored.selected = Some(inst_id.clone());
                            g.sequence += 1;
                            let _ = g.save();
                        }
                        push_snapshot(&app_ref, &state_ref, &run_ref);
                        Ok(Some(inst_id))
                    })
                }),
            );
            Ok(Value::String(task_id))
        }

        // ==================== M4: SKIN STUDIO, NEWS & TOOLBOX ====================
        "skinList" => {
            let pending_ids: Vec<String> = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let active_id = g.stored.account.as_deref();
                let mut ids = Vec::new();
                if let Some(aid) = active_id {
                    if let Some(acc) = g.stored.accounts.iter().find(|a| a.id == aid) {
                        if account_needs_microsoft_skin_sync(
                            acc,
                            &g.stored.skin_library,
                            &g.data_root,
                        )
                        .is_some()
                        {
                            ids.push(acc.id.clone());
                        }
                    }
                }
                for acc in &g.stored.accounts {
                    if Some(acc.id.as_str()) == active_id {
                        continue;
                    }
                    if account_needs_microsoft_skin_sync(
                        acc,
                        &g.stored.skin_library,
                        &g.data_root,
                    )
                    .is_some()
                    {
                        ids.push(acc.id.clone());
                    }
                }
                ids
            };
            for acc_id in pending_ids {
                let _ = sync_microsoft_account_skin(&app, &state_arc, &running, &acc_id).await;
            }
            let list = state_arc
                .lock()
                .map(|g| g.stored.skin_library.clone())
                .map_err(|_| "状态锁异常")?;
            Ok(serde_json::to_value(list).unwrap_or(json!([])))
        }
        "skinSearch" => {
            let keyword = data.get("keyword").and_then(|v| v.as_str()).unwrap_or("");
            let page = data.get("page").and_then(|v| v.as_u64()).unwrap_or(1);
            let order = data.get("order").and_then(|v| v.as_str()).unwrap_or("latest");
            skins::littleskin_search(keyword, page, order).await
        }
        "skinPageCount" => {
            let keyword = data.get("keyword").and_then(|v| v.as_str()).unwrap_or("");
            let count = skins::littleskin_page_count(keyword).await?;
            Ok(json!(count))
        }
        "skinImport" => {
            let paths: Vec<PathBuf> = if let Some(arr) = data.get("paths").and_then(|v| v.as_array())
            {
                arr.iter()
                    .filter_map(|v| v.as_str().map(PathBuf::from))
                    .collect()
            } else {
                rfd::FileDialog::new()
                    .set_title("选择玩家皮肤")
                    .add_filter("PNG 皮肤", &["png"])
                    .pick_files()
                    .unwrap_or_default()
            };
            if paths.len() > 50 {
                return Err("一次最多导入 50 张皮肤".into());
            }
            let data_root = state_arc
                .lock()
                .map(|g| g.data_root.clone())
                .map_err(|_| "状态锁异常")?;
            let mut items = Vec::new();
            let mut errors = Vec::new();
            for p in paths {
                let stem = p
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("皮肤")
                    .to_string();
                match skins::read_skin_file(&p)
                    .and_then(|bytes| skins::save_skin_bytes(&data_root, &bytes, &stem, "classic", "file"))
                {
                    Ok(item) => items.push(item),
                    Err(e) => errors.push(e),
                }
            }
            if !items.is_empty() {
                {
                    let mut g = state_arc.lock().map_err(|_| "状态锁异常")?;
                    for it in &items {
                        if !g.stored.skin_library.iter().any(|e| e.id == it.id) {
                            g.stored.skin_library.push(it.clone());
                        }
                    }
                    g.sequence += 1;
                    let _ = g.save();
                }
                push_snapshot(&app, &state_arc, &running);
            }
            Ok(json!({ "items": items, "errors": errors }))
        }
        "skinPreview" => {
            let source = data.get("source").and_then(|v| v.as_str()).unwrap_or("");
            if source == "local" {
                let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少皮肤 ID")?;
                let data_root = state_arc
                    .lock()
                    .map(|g| g.data_root.clone())
                    .map_err(|_| "状态锁异常")?;
                let (_bytes, height, png) = skins::read_local_skin(&data_root, id)?;
                Ok(json!({
                    "png": png,
                    "height": height,
                    "name": data.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                    "model": data.get("model").and_then(|v| v.as_str()).unwrap_or("classic"),
                }))
            } else {
                let (bytes, height, name, model) = skins::fetch_remote_skin(&data).await?;
                let png = format!(
                    "data:image/png;base64,{}",
                    base64::engine::general_purpose::STANDARD.encode(&bytes)
                );
                Ok(json!({ "png": png, "height": height, "name": name, "model": model }))
            }
        }
        "skinSave" => {
            let (bytes, _height, name_hint, model_hint) = skins::fetch_remote_skin(&data).await?;
            let name = data
                .get("name")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&name_hint);
            let model = data
                .get("model")
                .and_then(|v| v.as_str())
                .unwrap_or(&model_hint);
            let source = data.get("source").and_then(|v| v.as_str()).unwrap_or("link");
            let data_root = state_arc
                .lock()
                .map(|g| g.data_root.clone())
                .map_err(|_| "状态锁异常")?;
            let item = skins::save_skin_bytes(&data_root, &bytes, name, model, source)?;
            {
                let mut g = state_arc.lock().map_err(|_| "状态锁异常")?;
                if !g.stored.skin_library.iter().any(|e| e.id == item.id) {
                    g.stored.skin_library.push(item.clone());
                }
                g.sequence += 1;
                let _ = g.save();
            }
            push_snapshot(&app, &state_arc, &running);
            Ok(serde_json::to_value(item).unwrap_or(Value::Null))
        }
        "skinCreate" => {
            let png = data.get("png").and_then(|v| v.as_str()).unwrap_or("");
            let b64 = png
                .strip_prefix("data:image/png;base64,")
                .ok_or("皮肤图片格式无效")?;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(b64)
                .map_err(|_| "皮肤图片编码无效")?;
            let name = data.get("name").and_then(|v| v.as_str()).unwrap_or("自定义皮肤");
            let model = data.get("model").and_then(|v| v.as_str()).unwrap_or("classic");
            let data_root = state_arc
                .lock()
                .map(|g| g.data_root.clone())
                .map_err(|_| "状态锁异常")?;
            let item = skins::save_skin_bytes(&data_root, &bytes, name, model, "custom")?;
            {
                let mut g = state_arc.lock().map_err(|_| "状态锁异常")?;
                g.stored.skin_library.retain(|e| e.id != item.id);
                g.stored.skin_library.push(item.clone());
                g.sequence += 1;
                let _ = g.save();
            }
            push_snapshot(&app, &state_arc, &running);
            Ok(serde_json::to_value(item).unwrap_or(Value::Null))
        }
        "skinExport" => {
            let png = data.get("png").and_then(|v| v.as_str()).unwrap_or("");
            let b64 = png
                .strip_prefix("data:image/png;base64,")
                .ok_or("皮肤图片格式无效")?;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(b64)
                .map_err(|_| "皮肤图片编码无效")?;
            skins::validate_skin_png(&bytes)?;
            let raw_name = data.get("name").and_then(|v| v.as_str()).unwrap_or("custom-skin");
            let clean: String = raw_name
                .trim_end_matches(".png")
                .chars()
                .map(|c| if "<>:\"/\\|?*".contains(c) { '_' } else { c })
                .collect();
            let picked = rfd::FileDialog::new()
                .set_title("导出皮肤")
                .set_file_name(format!("{clean}.png"))
                .add_filter("PNG 皮肤", &["png"])
                .save_file();
            let Some(out_path) = picked else {
                return Ok(Value::Bool(false));
            };
            fs::write(&out_path, &bytes).map_err(|e| format!("导出皮肤失败: {e}"))?;
            Ok(Value::Bool(true))
        }
        "skinRemove" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少皮肤 ID")?;
            {
                let mut g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let in_use = g.stored.accounts.iter().any(|a| {
                    a.local_skin
                        .as_ref()
                        .and_then(|s| s.get("id"))
                        .and_then(|v| v.as_str())
                        == Some(id)
                });
                if in_use {
                    return Err("请先为使用此皮肤的账号换肤".into());
                }
                g.stored.skin_library.retain(|e| e.id != id);
                g.sequence += 1;
                let _ = g.save();
            }
            push_snapshot(&app, &state_arc, &running);
            Ok(json!({ "ok": true }))
        }
        "skinApply" => {
            let account_id = data
                .get("accountId")
                .and_then(|v| v.as_str())
                .map(String::from);
            let skin_id = data.get("id").and_then(|v| v.as_str()).map(String::from);
            let model = data
                .get("model")
                .and_then(|v| v.as_str())
                .unwrap_or("classic")
                .to_string();

            let (player, data_root) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let target_id = account_id
                    .or_else(|| g.stored.account.clone())
                    .ok_or("请先添加账号")?;
                let acc = g
                    .stored
                    .accounts
                    .iter()
                    .find(|a| a.id == target_id)
                    .cloned()
                    .ok_or("找不到指定账号")?;
                (acc, g.data_root.clone())
            };

            let Some(sid) = skin_id else {
                if player.account_type == "offline" {
                    let mut g = state_arc.lock().map_err(|_| "状态锁异常")?;
                    if let Some(a) = g.stored.accounts.iter_mut().find(|a| a.id == player.id) {
                        a.local_skin = None;
                    }
                    g.sequence += 1;
                    let _ = g.save();
                    drop(g);
                    push_snapshot(&app, &state_arc, &running);
                    return Ok(json!({ "ok": true }));
                }
                return Err("正版账号不能清空皮肤".into());
            };

            let (bytes, height, _png) = skins::read_local_skin(&data_root, &sid)?;
            let selected_model = skins::normalize_model(&model, height);
            let mut uploaded_url: Option<String> = None;

            if player.account_type == "microsoft" {
                let (session, refreshed_acc) = accounts::authorize_account(&player).await?;
                if let Some(ref updated) = refreshed_acc {
                    if let Ok(mut g) = state_arc.lock() {
                        if let Some(a) = g.stored.accounts.iter_mut().find(|a| a.id == player.id) {
                            *a = updated.clone();
                        }
                        let _ = g.save();
                    }
                }
                uploaded_url =
                    skins::upload_mojang_skin(&session.token, bytes, selected_model == "slim")
                        .await?;
            }

            {
                let mut g = state_arc.lock().map_err(|_| "状态锁异常")?;
                if let Some(a) = g.stored.accounts.iter_mut().find(|a| a.id == player.id) {
                    a.local_skin = Some(json!({ "id": sid, "model": selected_model }));
                    a.skin_model = Some(selected_model);
                    if let Some(u) = uploaded_url {
                        a.skin = Some(u);
                    }
                }
                g.sequence += 1;
                let _ = g.save();
            }
            push_snapshot(&app, &state_arc, &running);
            Ok(json!({ "ok": true }))
        }
        "skinSite" => {
            let key = data.get("key").and_then(|v| v.as_str()).unwrap_or("");
            let url = match key {
                "little" => "https://littleskin.cn/skinlib",
                "ely" => "https://ely.by/skins",
                "namemc" => "https://namemc.com/minecraft-skins/",
                "skindex" => "https://www.minecraftskins.com/",
                _ => return Err("未知皮肤站".into()),
            };
            open::that(url).map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
        "cachedNews" => {
            let data_root = state_arc
                .lock()
                .map(|g| g.data_root.clone())
                .map_err(|_| "状态锁异常")?;
            Ok(news::get_cached_news(&data_root))
        }
        "refreshNews" => {
            let force = data.get("force").and_then(|v| v.as_bool()).unwrap_or(false);
            let data_root = state_arc
                .lock()
                .map(|g| g.data_root.clone())
                .map_err(|_| "状态锁异常")?;
            Ok(news::refresh_news(&data_root, force).await)
        }
        "newsPatchNotes" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少版本 ID")?;
            let data_root = state_arc
                .lock()
                .map(|g| g.data_root.clone())
                .map_err(|_| "状态锁异常")?;
            let text = news::fetch_patch_notes(&data_root, id).await?;
            Ok(Value::String(text))
        }
        "newsPatchNotesHtml" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少版本 ID")?;
            let data_root = state_arc
                .lock()
                .map(|g| g.data_root.clone())
                .map_err(|_| "状态锁异常")?;
            let html = news::fetch_patch_notes_html(&data_root, id).await?;
            Ok(Value::String(html))
        }
        "openNewsArticle" => {
            let raw = data.get("url").and_then(|v| v.as_str()).unwrap_or("");
            let url = news::is_valid_news_article_url(raw).ok_or("新闻链接无效")?;
            open::that(url).map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true }))
        }
        "crashReport" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            let (data_root, game_dir) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = g.find_instance(id).ok_or("找不到指定实例")?;
                (g.data_root.clone(), PathBuf::from(inst.directory))
            };
            Ok(toolbox::crash_report(&data_root, id, &game_dir))
        }
        "launcherLog" => {
            let data_root = state_arc
                .lock()
                .map(|g| g.data_root.clone())
                .map_err(|_| "状态锁异常")?;
            Ok(toolbox::launcher_log_view(&data_root))
        }
        "log" => {
            let id = data.get("id").and_then(|v| v.as_str());
            let reveal = data.get("reveal").and_then(|v| v.as_bool()).unwrap_or(false);
            let data_root = state_arc
                .lock()
                .map(|g| g.data_root.clone())
                .map_err(|_| "状态锁异常")?;
            let file = if let Some(inst_id) = id {
                data_root.join("logs").join(format!("game-{inst_id}.log"))
            } else {
                data_root.join("logs").join("launcher.log")
            };
            if !file.is_file() {
                return Err("日志文件尚未生成".into());
            }
            if reveal {
                let _ = std::process::Command::new("explorer.exe")
                    .arg(format!("/select,{}", file.display()))
                    .spawn();
            } else {
                let _ = std::process::Command::new("notepad.exe").arg(&file).spawn();
            }
            Ok(json!({ "ok": true }))
        }
        "clearCache" => {
            if let Some(mgr) = app.try_state::<JobManager>() {
                if mgr.has_active_jobs() {
                    return Err("请等下载任务结束".into());
                }
            }
            let data_root = state_arc
                .lock()
                .map(|g| g.data_root.clone())
                .map_err(|_| "状态锁异常")?;
            let cleared_bytes = toolbox::clear_cache(&data_root);
            toolbox::append_launcher_log(&data_root, &format!("已清理缓存 {cleared_bytes} 字节"));
            Ok(json!({ "clearedBytes": cleared_bytes }))
        }
        "backup" => {
            let id = data.get("id").and_then(|v| v.as_str()).ok_or("缺少实例 ID")?;
            if running.is_running(id) {
                return Err("请先退出游戏".into());
            }
            let (name, game_dir) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let inst = g.find_instance(id).ok_or("找不到指定实例")?;
                (inst.name, PathBuf::from(inst.directory))
            };
            let clean: String = name
                .chars()
                .map(|c| if "<>:\"/\\|?*".contains(c) { '_' } else { c })
                .collect();
            let picked = rfd::FileDialog::new()
                .set_title("备份游戏存档")
                .set_file_name(format!("Minecraft-{clean}-存档备份.zip"))
                .add_filter("存档 ZIP", &["zip"])
                .save_file();
            let Some(out_path) = picked else {
                return Ok(Value::Bool(false));
            };
            toolbox::backup_saves(&game_dir, &out_path)?;
            Ok(Value::Bool(true))
        }
        "roomInfo" => Ok(toolbox::room_info(running.lan_hosts())),
        "sakuraState" => {
            let sk = app
                .try_state::<sakura::SakuraManager>()
                .ok_or("樱花联机模块未初始化")?
                .inner()
                .clone();
            let snap = sk.snapshot();
            Ok(serde_json::to_value(snap).unwrap_or(Value::Null))
        }
        "sakuraLogin" => {
            let token = data
                .get("token")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let sk = app
                .try_state::<sakura::SakuraManager>()
                .ok_or("樱花联机模块未初始化")?
                .inner()
                .clone();
            let snap = sk.login(&token).await?;
            Ok(serde_json::to_value(snap).unwrap_or(Value::Null))
        }
        "sakuraLogout" => {
            let sk = app
                .try_state::<sakura::SakuraManager>()
                .ok_or("樱花联机模块未初始化")?
                .inner()
                .clone();
            let snap = sk.logout();
            Ok(serde_json::to_value(snap).unwrap_or(Value::Null))
        }
        "sakuraRefresh" => {
            let sk = app
                .try_state::<sakura::SakuraManager>()
                .ok_or("樱花联机模块未初始化")?
                .inner()
                .clone();
            let snap = sk.refresh_account().await?;
            Ok(serde_json::to_value(snap).unwrap_or(Value::Null))
        }
        "sakuraCreateTunnel" => {
            let node_id = data.get("nodeId").and_then(|v| v.as_i64()).unwrap_or(0);
            let name = data
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("pizza-mc")
                .to_string();
            let local_port = data
                .get("localPort")
                .and_then(|v| v.as_u64())
                .unwrap_or(25565) as u16;
            let sk = app
                .try_state::<sakura::SakuraManager>()
                .ok_or("樱花联机模块未初始化")?
                .inner()
                .clone();
            let snap = sk.create_tunnel(node_id, &name, local_port).await?;
            Ok(serde_json::to_value(snap).unwrap_or(Value::Null))
        }
        "sakuraDeleteTunnel" => {
            let tunnel_id = data.get("tunnelId").and_then(|v| v.as_i64()).unwrap_or(0);
            let sk = app
                .try_state::<sakura::SakuraManager>()
                .ok_or("樱花联机模块未初始化")?
                .inner()
                .clone();
            let snap = sk.delete_tunnel(tunnel_id).await?;
            Ok(serde_json::to_value(snap).unwrap_or(Value::Null))
        }
        "sakuraStart" => {
            let tunnel_id = data.get("tunnelId").and_then(|v| v.as_i64()).unwrap_or(0);
            let local_port = data
                .get("localPort")
                .and_then(|v| v.as_u64())
                .and_then(|p| if p > 0 && p <= 65535 { Some(p as u16) } else { None });
            let sk = app
                .try_state::<sakura::SakuraManager>()
                .ok_or("樱花联机模块未初始化")?
                .inner()
                .clone();
            let snap = sk.start_tunnel(tunnel_id, local_port).await?;
            Ok(serde_json::to_value(snap).unwrap_or(Value::Null))
        }
        "sakuraStop" => {
            let sk = app
                .try_state::<sakura::SakuraManager>()
                .ok_or("樱花联机模块未初始化")?
                .inner()
                .clone();
            sk.stop_sync();
            let snap = sk.snapshot();
            Ok(serde_json::to_value(snap).unwrap_or(Value::Null))
        }
        "feedback" => {
            let text = data
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if text.is_empty() {
                return Err("请先填写问题或建议".into());
            }
            let picked = rfd::FileDialog::new()
                .set_title("保存反馈文本")
                .set_file_name("MC-启动器-反馈.txt")
                .add_filter("文本文件", &["txt"])
                .save_file();
            let Some(out_path) = picked else {
                return Ok(Value::Bool(false));
            };
            let body = format!("PIZZA {APP_VERSION} · Windows x64 (Tauri v2)\r\n\r\n{text}\r\n");
            fs::write(&out_path, body).map_err(|e| format!("保存反馈失败: {e}"))?;
            Ok(Value::Bool(true))
        }
        "licenses" => {
            let data_root = state_arc
                .lock()
                .map(|g| g.data_root.clone())
                .map_err(|_| "状态锁异常")?;
            let lic_path = data_root.join("第三方许可.txt");
            if !lic_path.is_file() {
                let _ = fs::write(
                    &lic_path,
                    "PIZZA Launcher (Tauri v2 Native Build)\r\nBuilt with Tauri v2, Rust, Vue 3, Three.js, skinview3d.\r\n",
                );
            }
            let _ = std::process::Command::new("notepad.exe").arg(&lic_path).spawn();
            Ok(json!({ "ok": true }))
        }

        // ==================== M5: NATIVE SINGLE-EXE SELF-UPDATER ====================
        "update" => {
            let upd = app
                .try_state::<updater::AppUpdater>()
                .ok_or("更新器未初始化")?
                .inner()
                .clone();
            let (custom_feed, source_pref) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                (
                    effective_update_feed(&g.stored.settings.update_feed),
                    g.stored.settings.source.clone(),
                )
            };
            let snap = upd.check(&custom_feed, &source_pref).await?;
            Ok(serde_json::to_value(snap).unwrap_or(Value::Null))
        }
        "updateDownload" => {
            let upd = app
                .try_state::<updater::AppUpdater>()
                .ok_or("更新器未初始化")?
                .inner()
                .clone();
            let data_root = state_arc
                .lock()
                .map(|g| g.data_root.clone())
                .map_err(|_| "状态锁异常")?;
            let snap = upd.download(&data_root).await?;
            Ok(serde_json::to_value(snap).unwrap_or(Value::Null))
        }
        "updateInstall" => {
            let upd = app
                .try_state::<updater::AppUpdater>()
                .ok_or("更新器未初始化")?
                .inner()
                .clone();
            upd.apply_and_relaunch()?;
            let app_exit = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(120));
                app_exit.exit(0);
            });
            Ok(json!({ "ok": true }))
        }
        // ==================== UNIFIED GLOBAL KEYBINDS ====================
        "keybindsConfig" => {
            let kb = {
                let mut g = state_arc.lock().map_err(|_| "状态锁异常")?;
                if let Some(enabled) = data.get("enabled").and_then(|v| v.as_bool()) {
                    g.stored.keybinds.enabled = enabled;
                }
                if let Some(sync_from_game) = data.get("syncFromGame").and_then(|v| v.as_bool()) {
                    g.stored.keybinds.sync_from_game = sync_from_game;
                }
                g.stored.keybinds.auto_unbind_conflicts = false;
                g.sequence += 1;
                g.save()?;
                g.stored.keybinds.clone()
            };
            push_snapshot(&app, &state_arc, &running);
            Ok(serde_json::to_value(kb).unwrap_or(Value::Null))
        }
        "keybindsSet" => {
            let key_id = data
                .get("keyId")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or("缺少键位 ID")?
                .to_string();
            let reset = data.get("reset").and_then(|v| v.as_bool()).unwrap_or(false);
            let value = data
                .get("value")
                .and_then(|v| v.as_str())
                .unwrap_or("key.keyboard.unknown");
            let label = data.get("label").and_then(|v| v.as_str());
            let source = data.get("source").and_then(|v| v.as_str());
            let is_mod = data.get("isMod").and_then(|v| v.as_bool()).unwrap_or(false);

            let (kb, cleared) = {
                let mut g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let cleared = if reset {
                    keybinds::reset_single_override(&mut g.stored.keybinds, &key_id);
                    Vec::new()
                } else {
                    keybinds::set_override(
                        &mut g.stored.keybinds,
                        &key_id,
                        value,
                        label,
                        source,
                        is_mod,
                    )
                };
                g.sequence += 1;
                g.save()?;
                (g.stored.keybinds.clone(), cleared)
            };
            push_snapshot(&app, &state_arc, &running);
            Ok(json!({ "keybinds": kb, "cleared": cleared }))
        }
        "keybindsKeepOnly" => {
            let key_id = data
                .get("keyId")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or("缺少键位 ID")?
                .to_string();
            let (kb, cleared) = {
                let mut g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let cleared = keybinds::keep_only_for_key(&mut g.stored.keybinds, &key_id)?;
                g.sequence += 1;
                g.save()?;
                (g.stored.keybinds.clone(), cleared)
            };
            push_snapshot(&app, &state_arc, &running);
            Ok(json!({ "keybinds": kb, "cleared": cleared }))
        }
        "keybindsRestore" => {
            let restored: keybinds::KeybindConfig = serde_json::from_value(
                data.get("keybinds").cloned().unwrap_or(Value::Null),
            )
            .map_err(|e| format!("还原键位配置失败：{e}"))?;
            let kb = {
                let mut g = state_arc.lock().map_err(|_| "状态锁异常")?;
                g.stored.keybinds = restored;
                g.sequence += 1;
                g.save()?;
                g.stored.keybinds.clone()
            };
            push_snapshot(&app, &state_arc, &running);
            Ok(serde_json::to_value(kb).unwrap_or(Value::Null))
        }
        "keybindsResetAll" => {
            let kb = {
                let mut g = state_arc.lock().map_err(|_| "状态锁异常")?;
                // Restore vanilla keys by removing overrides; restore Mod keys to their scanned defaults
                let keys: Vec<String> = g.stored.keybinds.overrides.keys().cloned().collect();
                for k in keys {
                    keybinds::reset_single_override(&mut g.stored.keybinds, &k);
                }
                g.stored.keybinds.issues.clear();
                g.sequence += 1;
                g.save()?;
                g.stored.keybinds.clone()
            };
            push_snapshot(&app, &state_arc, &running);
            Ok(serde_json::to_value(kb).unwrap_or(Value::Null))
        }
        "keybindsSyncAll" => {
            let (mut kb_cfg, targets) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let targets: Vec<keybinds::InstanceSyncTarget> = g
                    .all_instances()
                    .into_iter()
                    .map(|inst| keybinds::InstanceSyncTarget {
                        id: inst.id,
                        name: inst.name,
                        version: inst.version,
                        loader: inst.loader,
                        game_dir: inst.directory,
                    })
                    .collect();
                (g.stored.keybinds.clone(), targets)
            };
            let (kb_done, summary) = tokio::task::spawn_blocking(move || {
                let summary = keybinds::sync_all_instances(&mut kb_cfg, &targets);
                (kb_cfg, summary)
            })
            .await
            .map_err(|e| format!("同步键位失败：{e}"))?;

            {
                let mut g = state_arc.lock().map_err(|_| "状态锁异常")?;
                g.stored.keybinds = kb_done.clone();
                g.sequence += 1;
                g.save()?;
            }
            push_snapshot(&app, &state_arc, &running);
            Ok(json!({ "keybinds": kb_done, "summary": summary }))
        }
        "keybindsAutoImportMods" => {
            let targets = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                g.all_instances()
                    .into_iter()
                    .map(|inst| keybinds::InstanceSyncTarget {
                        id: inst.id,
                        name: inst.name,
                        version: inst.version,
                        loader: inst.loader,
                        game_dir: inst.directory,
                    })
                    .collect::<Vec<_>>()
            };
            let scanned = tokio::task::spawn_blocking(move || keybinds::scan_mod_keys(&targets))
                .await
                .map_err(|e| format!("扫描 Mod 键位失败：{e}"))?;
            let total_scanned = scanned.len();
            let (kb, added, refreshed) = {
                let mut g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let (added, refreshed) =
                    keybinds::import_scanned_mod_keys(&mut g.stored.keybinds, &scanned);
                if added > 0 || refreshed > 0 {
                    g.sequence += 1;
                    g.save()?;
                }
                (g.stored.keybinds.clone(), added, refreshed)
            };
            if added > 0 || refreshed > 0 {
                push_snapshot(&app, &state_arc, &running);
            }
            Ok(json!({
                "keybinds": kb,
                "added": added,
                "refreshed": refreshed,
                "total": total_scanned,
            }))
        }
        "keybindsScanMods" => {
            let targets = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                g.all_instances()
                    .into_iter()
                    .map(|inst| keybinds::InstanceSyncTarget {
                        id: inst.id,
                        name: inst.name,
                        version: inst.version,
                        loader: inst.loader,
                        game_dir: inst.directory,
                    })
                    .collect::<Vec<_>>()
            };
            let scanned = tokio::task::spawn_blocking(move || keybinds::scan_mod_keys(&targets))
                .await
                .map_err(|e| format!("扫描 Mod 键位失败：{e}"))?;
            Ok(serde_json::to_value(scanned).unwrap_or(Value::Null))
        }
        "keybindsImportMods" => {
            let items = data
                .get("items")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let (kb, added) = {
                let mut g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let mut parsed: Vec<keybinds::ScannedModKey> = Vec::new();
                for item in items {
                    let Some(key_id) = item.get("keyId").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) else {
                        continue;
                    };
                    parsed.push(keybinds::ScannedModKey {
                        key_id: key_id.to_string(),
                        label: item.get("label").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                        en_label: item.get("enLabel").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                        source: item.get("source").and_then(|v| v.as_str()).unwrap_or("Mod").to_string(),
                        en_source: item.get("enSource").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                        mod_id: item.get("modId").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                        value: keybinds::normalize_options_value(
                            item.get("value").and_then(|v| v.as_str()).unwrap_or("key.keyboard.unknown"),
                        ),
                        instance_id: String::new(),
                        instance_name: String::new(),
                    });
                }
                let (added, refreshed) =
                    keybinds::import_scanned_mod_keys(&mut g.stored.keybinds, &parsed);
                if added > 0 || refreshed > 0 {
                    g.sequence += 1;
                    g.save()?;
                }
                (g.stored.keybinds.clone(), added)
            };
            push_snapshot(&app, &state_arc, &running);
            Ok(json!({ "keybinds": kb, "added": added, "cleared": Vec::<String>::new() }))
        }
        "keybindsResolveIssue" => {
            let issue_id = data
                .get("issueId")
                .and_then(|v| v.as_str())
                .ok_or("缺少待迁移条目 ID")?;
            let resolve_act = data
                .get("action")
                .and_then(|v| v.as_str())
                .ok_or("缺少处理方式")?;
            let (kb, message) = {
                let mut g = state_arc.lock().map_err(|_| "状态锁异常")?;
                let msg = keybinds::resolve_issue(&mut g.stored.keybinds, issue_id, resolve_act)?;
                g.sequence += 1;
                g.save()?;
                (g.stored.keybinds.clone(), msg)
            };
            push_snapshot(&app, &state_arc, &running);
            Ok(json!({ "keybinds": kb, "message": message }))
        }
        "wallpapersList" => {
            let (local_entries, selected_id, saved_settings) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                (
                    g.stored.big_screen_local_wallpapers.clone(),
                    g.stored.big_screen_wallpaper_id.clone(),
                    g.stored.big_screen_wallpaper_settings.clone(),
                )
            };
            let lib = tokio::task::spawn_blocking(move || {
                wallpaper::scan_wallpapers(&local_entries, &selected_id, &saved_settings)
            })
            .await
            .map_err(|e| e.to_string())?;
            serde_json::to_value(lib).map_err(|e| e.to_string())
        }
        "wallpaperSelect" => {
            let id = data
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            {
                let mut g = state_arc.lock().map_err(|_| "状态锁异常")?;
                if g.stored.big_screen_wallpaper_id != id {
                    g.stored.big_screen_wallpaper_id = id.clone();
                    g.sequence += 1;
                    g.save()?;
                }
            }
            Ok(json!({ "selectedId": id }))
        }
        "wallpaperSyncWe" => {
            let (local_entries, current_selected, saved_settings) = {
                let g = state_arc.lock().map_err(|_| "状态锁异常")?;
                (
                    g.stored.big_screen_local_wallpapers.clone(),
                    g.stored.big_screen_wallpaper_id.clone(),
                    g.stored.big_screen_wallpaper_settings.clone(),
                )
            };
            // Rescan Steam Wallpaper workshop items WITHOUT overwriting the user's current wallpaper!
            let lib = tokio::task::spawn_blocking(move || {
                wallpaper::scan_wallpapers(&local_entries, &current_selected, &saved_settings)
            })
            .await
            .map_err(|e| e.to_string())?;
            let we_count = lib.items.iter().filter(|i| i.source == "we").count();
            let msg = if !lib.steam_detected {
                "未检测到本机 Steam 路径，可先导入本地视频或图片作为动态壁纸".to_string()
            } else if !lib.we_detected && we_count == 0 {
                "未检测到 Steam Wallpaper（Wallpaper Engine）订阅壁纸，可先导入本地视频或图片".to_string()
            } else if we_count > 0 {
                format!("已同步 {we_count} 个 Wallpaper 动态壁纸，当前壁纸保持不变")
            } else {
                "未发现 Wallpaper 订阅壁纸，可导入本地 MP4 / WebM 视频".to_string()
            };
            Ok(json!({ "library": lib, "message": msg }))
        }
        "wallpaperUpdateSettings" => {
            let id = data
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or("缺少壁纸 ID")?
                .to_string();
            let reset = data.get("reset").and_then(|v| v.as_bool()).unwrap_or(false);
            let apply_native = data
                .get("applyNative")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let incoming = data
                .get("values")
                .and_then(|v| v.as_object())
                .cloned()
                .unwrap_or_default();
            let we_props = data
                .get("weProperties")
                .and_then(|v| v.as_object())
                .cloned();

            let saved_entry = {
                let mut g = state_arc.lock().map_err(|_| "状态锁异常")?;
                if reset {
                    g.stored.big_screen_wallpaper_settings.remove(&id);
                } else {
                    let entry = g
                        .stored
                        .big_screen_wallpaper_settings
                        .entry(id.clone())
                        .or_default();
                    for (k, v) in incoming {
                        if v.is_null() {
                            entry.remove(&k);
                        } else {
                            entry.insert(k, v);
                        }
                    }
                }
                g.save()?;
                g.stored
                    .big_screen_wallpaper_settings
                    .get(&id)
                    .cloned()
                    .unwrap_or_default()
            };

            if apply_native {
                let props_to_send = we_props.unwrap_or_else(|| saved_entry.clone());
                if !props_to_send.is_empty() {
                    let we_stage =
                        Arc::clone(app.state::<Arc<wallpaper::WeStageController>>().inner());
                    tokio::task::spawn_blocking(move || {
                        let _ = we_stage.apply_properties(&props_to_send);
                    })
                    .await
                    .map_err(|e| e.to_string())?;
                }
            }
            Ok(json!({ "id": id, "values": saved_entry }))
        }
        "wallpaperPickPropertyFile" => {
            let title = data
                .get("title")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("选择 Wallpaper 自定义图片或文件")
                .to_string();
            let picked = rfd::FileDialog::new()
                .set_title(&title)
                .add_filter(
                    "图片与媒体",
                    &["png", "jpg", "jpeg", "webp", "gif", "bmp", "mp4", "webm"],
                )
                .add_filter("所有文件", &["*"])
                .pick_file();
            let Some(file_path) = picked else {
                return Ok(Value::Null);
            };
            Ok(json!({ "path": file_path.to_string_lossy().to_string() }))
        }
        "weStageOpen" => {
            let project_path = data
                .get("projectPath")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let wallpaper_id = data
                .get("wallpaperId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let initial_props = data
                .get("properties")
                .and_then(|v| v.as_object())
                .cloned()
                .or_else(|| {
                    if wallpaper_id.is_empty() {
                        return None;
                    }
                    state_arc.lock().ok().and_then(|g| {
                        g.stored
                            .big_screen_wallpaper_settings
                            .get(&wallpaper_id)
                            .cloned()
                    })
                });
            let pizza_hwnd = app
                .get_webview_window("main")
                .and_then(|w| w.hwnd().ok())
                .map(|h| h.0 as isize)
                .unwrap_or(0);
            if pizza_hwnd == 0 {
                return Err("主窗口尚未就绪".into());
            }
            let we_stage = Arc::clone(app.state::<Arc<wallpaper::WeStageController>>().inner());
            let active = tokio::task::spawn_blocking(move || {
                we_stage.open_scene(pizza_hwnd, &project_path, initial_props.as_ref())
            })
            .await
            .map_err(|e| e.to_string())??;
            Ok(json!({ "active": active }))
        }
        "weStageSnapshot" => {
            let max_width = data
                .get("maxWidth")
                .and_then(|v| v.as_i64())
                .map(|n| n as i32)
                .unwrap_or(960);
            let we_stage = Arc::clone(app.state::<Arc<wallpaper::WeStageController>>().inner());
            let data_url =
                tokio::task::spawn_blocking(move || we_stage.capture_snapshot_data_url(max_width))
                    .await
                    .map_err(|e| e.to_string())?;
            Ok(json!({ "dataUrl": data_url }))
        }
        "weStageClose" => {
            let hide_only = data
                .get("hideOnly")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let we_stage = Arc::clone(app.state::<Arc<wallpaper::WeStageController>>().inner());
            if hide_only {
                let pizza_hwnd = app
                    .get_webview_window("main")
                    .and_then(|w| w.hwnd().ok())
                    .map(|h| h.0 as isize)
                    .unwrap_or(0);
                we_stage.set_visible(pizza_hwnd, false);
            } else {
                tokio::task::spawn_blocking(move || {
                    we_stage.close();
                })
                .await
                .map_err(|e| e.to_string())?;
            }
            Ok(json!({ "active": false }))
        }
        "wallpaperImportLocal" => {
            let picked = rfd::FileDialog::new()
                .set_title("选择动态壁纸视频或图片")
                .add_filter(
                    "视频与图片",
                    &["mp4", "webm", "m4v", "png", "jpg", "jpeg", "webp", "gif"],
                )
                .pick_file();
            let Some(file_path) = picked else {
                return Ok(Value::Null);
            };
            let title = file_path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("本地壁纸")
                .to_string();
            let kind = wallpaper::classify_local_kind(&file_path).to_string();
            let path_str = file_path.to_string_lossy().to_string();
            let id = format!("local:{}", uuid::Uuid::new_v4().simple());
            let (local_entries, selected_id, saved_settings) = {
                let mut g = state_arc.lock().map_err(|_| "状态锁异常")?;
                g.stored
                    .big_screen_local_wallpapers
                    .retain(|e| !e.path.eq_ignore_ascii_case(&path_str));
                g.stored.big_screen_local_wallpapers.insert(
                    0,
                    wallpaper::LocalWallpaperEntry {
                        id: id.clone(),
                        title: title.clone(),
                        path: path_str,
                        kind,
                    },
                );
                g.stored.big_screen_wallpaper_id = id.clone();
                g.sequence += 1;
                g.save()?;
                (
                    g.stored.big_screen_local_wallpapers.clone(),
                    id,
                    g.stored.big_screen_wallpaper_settings.clone(),
                )
            };
            push_snapshot(&app, &state_arc, &running);
            let lib = tokio::task::spawn_blocking(move || {
                wallpaper::scan_wallpapers(&local_entries, &selected_id, &saved_settings)
            })
            .await
            .map_err(|e| e.to_string())?;
            Ok(json!({ "library": lib, "message": format!("已导入并应用壁纸：{title}") }))
        }
        "wallpaperDeleteLocal" => {
            let id = data
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or("缺少壁纸 ID")?
                .to_string();
            let (local_entries, selected_id, saved_settings) = {
                let mut g = state_arc.lock().map_err(|_| "状态锁异常")?;
                g.stored.big_screen_local_wallpapers.retain(|e| e.id != id);
                g.stored.big_screen_wallpaper_settings.remove(&id);
                if g.stored.big_screen_wallpaper_id == id {
                    g.stored.big_screen_wallpaper_id.clear();
                }
                g.sequence += 1;
                g.save()?;
                (
                    g.stored.big_screen_local_wallpapers.clone(),
                    g.stored.big_screen_wallpaper_id.clone(),
                    g.stored.big_screen_wallpaper_settings.clone(),
                )
            };
            push_snapshot(&app, &state_arc, &running);
            let lib = tokio::task::spawn_blocking(move || {
                wallpaper::scan_wallpapers(&local_entries, &selected_id, &saved_settings)
            })
            .await
            .map_err(|e| e.to_string())?;
            serde_json::to_value(lib).map_err(|e| e.to_string())
        }
        _ => Err(format!("未知操作：{action}")),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    updater::cleanup_old_exe_on_startup();
    let app_state = Arc::new(Mutex::new(AppState::load()));
    if let Ok(g) = app_state.lock() {
        toolbox::append_launcher_log(&g.data_root, &format!("PIZZA {APP_VERSION} (Tauri v2) 已启动"));
    }
    let running = Arc::new(RunningGames::default());

    let state_setup = Arc::clone(&app_state);
    let run_setup = Arc::clone(&running);

    let sakura_data_root = app_state
        .lock()
        .map(|g| g.data_root.clone())
        .unwrap_or_else(|_| resolve_data_root());
    let sakura_mgr = sakura::SakuraManager::new(sakura_data_root);

    let state_media = Arc::clone(&app_state);
    let last_maximized = Arc::new(std::sync::atomic::AtomicBool::new(false));

    tauri::Builder::default()
        .register_uri_scheme_protocol("pizza-media", move |_ctx, request| {
            let allowed: HashSet<String> = state_media
                .lock()
                .ok()
                .map(|g| {
                    g.stored
                        .big_screen_local_wallpapers
                        .iter()
                        .map(|e| e.path.replace('\\', "/").to_ascii_lowercase())
                        .collect()
                })
                .unwrap_or_default();
            let range = request
                .headers()
                .get("range")
                .and_then(|v| v.to_str().ok());
            let (status, headers, body) =
                wallpaper::serve_media_request(request.uri().path(), range, &allowed);
            let mut builder = tauri::http::Response::builder().status(status);
            for (k, v) in headers {
                builder = builder.header(k, v);
            }
            builder.body(body).unwrap_or_else(|_| {
                tauri::http::Response::builder()
                    .status(500)
                    .body(Vec::new())
                    .unwrap()
            })
        })
        .manage(Arc::clone(&app_state))
        .manage(Arc::clone(&running))
        .manage(pack_update::PackReviewBroker::default())
        .manage(sakura_mgr)
        .manage(Arc::new(wallpaper::WeStageController::new()))
        .setup(move |app| {
            let app_change = app.handle().clone();
            let st_change = Arc::clone(&state_setup);
            let rn_change = Arc::clone(&run_setup);
            let app_prog = app.handle().clone();
            let st_prog = Arc::clone(&state_setup);

            let job_mgr = JobManager::new(
                Arc::new(move || {
                    if let Ok(mut g) = st_change.lock() {
                        g.sequence += 1;
                    }
                    push_snapshot(&app_change, &st_change, &rn_change);
                }),
                Arc::new(move |ev| {
                    let seq = st_prog
                        .lock()
                        .map(|mut g| {
                            g.sequence += 1;
                            g.sequence
                        })
                        .unwrap_or(0);
                    let _ = app_prog.emit(
                        "launcher:job-progress",
                        json!({
                            "sequence": seq,
                            "id": ev.id,
                            "progress": ev.progress,
                            "speed": ev.speed,
                            "remaining": ev.remaining,
                            "detail": ev.detail,
                            "transfer": ev.transfer,
                            "steps": ev.steps,
                        }),
                    );
                }),
            );
            app.manage(job_mgr);

            let app_upd = app.handle().clone();
            let st_upd = Arc::clone(&state_setup);
            let rn_upd = Arc::clone(&run_setup);
            let app_updater = updater::AppUpdater::new(
                APP_VERSION,
                Arc::new(move || {
                    if let Ok(mut g) = st_upd.lock() {
                        g.sequence += 1;
                    }
                    push_snapshot(&app_upd, &st_upd, &rn_upd);
                }),
            );
            app.manage(app_updater.clone());

            // Failsafe: ensure main window always becomes visible even if frontend reveal stalls
            // Remove Windows 11's weird 1px DWM border on transparent main window right at startup
            if let Some(w) = app.get_webview_window("main") {
                if let Ok(hwnd) = w.hwnd() {
                    wallpaper::configure_main_window_chrome(hwnd.0 as isize);
                }
            }

            let app_reveal = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(650)).await;
                if let Some(w) = app_reveal.get_webview_window("main") {
                    if !w.is_visible().unwrap_or(true) {
                        let _ = w.show();
                    }
                }
            });

            // Background cold-start tasks: detect known external launcher dirs + warm Java cache
            // without blocking Tauri window creation or first paint.
            let app_bg = app.handle().clone();
            let st_bg = Arc::clone(&state_setup);
            let rn_bg = Arc::clone(&run_setup);
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                let cfg = st_bg.lock().ok().map(|g| {
                    (
                        g.data_root.clone(),
                        g.stored.settings.game_dir_hints_dismissed,
                        g.stored.settings.game_dirs.clone(),
                    )
                });
                if let Some((data_root, hints_dismissed, existing_dirs)) = cfg {
                    let hints = tokio::task::spawn_blocking(move || {
                        let h = if !hints_dismissed {
                            game_dirs::detect_known_game_dirs(&existing_dirs)
                        } else {
                            Vec::new()
                        };
                        // Warm Java runtime cache so Launch / Settings->Launch respond in <1ms
                        let _ = java::list_java(&[], &data_root);
                        h
                    })
                    .await
                    .unwrap_or_default();
                    if !hints.is_empty() {
                        if let Ok(mut g) = st_bg.lock() {
                            g.game_dir_hints = hints;
                            g.sequence += 1;
                        }
                        push_snapshot(&app_bg, &st_bg, &rn_bg);
                    }
                }
            });

            // Auto-check for updates in background after launch if enabled (or if PIZZA_UPDATE_FEED override is set)
            let st_auto = Arc::clone(&state_setup);
            let env_feed = std::env::var("PIZZA_UPDATE_FEED")
                .ok()
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty());
            tauri::async_runtime::spawn(async move {
                let delay_ms = if env_feed.is_some() { 800 } else { 2500 };
                tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                let auto_cfg = st_auto.lock().ok().and_then(|g| {
                    if let Some(ref feed) = env_feed {
                        Some((feed.clone(), g.stored.settings.source.clone()))
                    } else if g.stored.settings.check_updates {
                        Some((
                            g.stored.settings.update_feed.clone(),
                            g.stored.settings.source.clone(),
                        ))
                    } else {
                        None
                    }
                });
                if let Some((feed, source_pref)) = auto_cfg {
                    let _ = app_updater.check(&feed, &source_pref).await;
                }
            });

            // Background modpack update check for instances linked to online modpacks
            let app_pk = app.handle().clone();
            let st_pk = Arc::clone(&state_setup);
            let rn_pk = Arc::clone(&run_setup);
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(3200)).await;
                let (candidates, prefer_mirror) = match st_pk.lock() {
                    Ok(g) => (
                        g.stored
                            .instances
                            .iter()
                            .filter_map(|inst| {
                                inst.pack
                                    .as_ref()
                                    .filter(|p| p.platform.is_some() && p.project.is_some() && p.release_id.is_some())
                                    .map(|p| (inst.id.clone(), p.clone(), inst.loader.clone()))
                            })
                            .collect::<Vec<_>>(),
                        g.stored.settings.source == "mirror",
                    ),
                    Err(_) => return,
                };
                if candidates.is_empty() {
                    return;
                }
                let mut found = HashMap::new();
                for (inst_id, pack, loader) in candidates {
                    if let Some(hint) = pack_update::check_single_pack_update(&pack, &loader, prefer_mirror).await {
                        found.insert(inst_id, hint);
                    }
                }
                if !found.is_empty() {
                    if let Ok(mut g) = st_pk.lock() {
                        g.pack_updates = found;
                        g.sequence += 1;
                    }
                    push_snapshot(&app_pk, &st_pk, &rn_pk);
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![launcher_call])
        .on_window_event(move |window, event| {
            let sync_we = |force_hide: bool| {
                if let Some(we) = window.app_handle().try_state::<Arc<wallpaper::WeStageController>>() {
                    if let Ok(hwnd) = window.hwnd() {
                        we.sync_to_parent(hwnd.0 as isize, force_hide);
                    }
                }
            };
            match event {
                WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed => {
                    if let Some(we) = window.app_handle().try_state::<Arc<wallpaper::WeStageController>>() {
                        we.close();
                    }
                    if matches!(event, WindowEvent::Destroyed) {
                        if let Some(sk) = window.app_handle().try_state::<sakura::SakuraManager>() {
                            sk.stop_sync();
                        }
                    }
                }
                WindowEvent::Moved(_) => {
                    if let Some(we) = window.app_handle().try_state::<Arc<wallpaper::WeStageController>>() {
                        if let Ok(hwnd) = window.hwnd() {
                            we.sync_moved(hwnd.0 as isize);
                        }
                    }
                }
                WindowEvent::Focused(true) => {
                    sync_we(false);
                }
                WindowEvent::Resized(_) => {
                    let is_min = window.is_minimized().unwrap_or(false);
                    sync_we(is_min);
                    let is_max = window.is_maximized().unwrap_or(false);
                    let prev = last_maximized.swap(is_max, std::sync::atomic::Ordering::Relaxed);
                    if is_max != prev {
                        if let Ok(hwnd) = window.hwnd() {
                            wallpaper::sync_main_window_corners(hwnd.0 as isize, is_max);
                        }
                        let app = window.app_handle();
                        if let (Some(st), Some(rn)) = (
                            app.try_state::<Arc<Mutex<AppState>>>(),
                            app.try_state::<Arc<RunningGames>>(),
                        ) {
                            if let Ok(mut guard) = st.lock() {
                                guard.sequence += 1;
                            }
                            push_snapshot(app, &st, &rn);
                        }
                    }
                }
                _ => {}
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running PIZZA launcher");
}

#[cfg(test)]
mod migration_tests {
    use super::*;

    #[test]
    fn migrates_sibling_mc_launcher_to_appdata_and_rewrites_stored_paths() {
        let base = std::env::temp_dir().join(format!("pizza-mig-std-{}", uuid::Uuid::new_v4()));
        let exe_dir = base.join("desktop");
        let app_data = base.join("roaming");
        let old_root = exe_dir.join("MC Launcher");
        fs::create_dir_all(&old_root).unwrap();
        fs::create_dir_all(&app_data).unwrap();
        fs::write(old_root.join("launcher.json"), "{}").unwrap();

        let (resolved, migrated) = resolve_data_root_for(Some(&exe_dir), &app_data);
        let expected_new = app_data.join("Pizza Launcher");
        assert_eq!(resolved, expected_new);
        assert_eq!(migrated.as_deref(), Some(old_root.as_path()));
        assert!(!old_root.exists());
        assert!(expected_new.join("launcher.json").exists());

        let mut stored = StoredState::default();
        stored.settings.install_root = old_root.join("minecraft").to_string_lossy().to_string();
        stored.background_file = old_root.join("bg.png").to_string_lossy().to_string();
        stored.settings.game_dirs.push(RegisteredGameDir {
            id: "d1".into(),
            path: old_root.join("minecraft").to_string_lossy().to_string(),
            label: "默认".into(),
            added_at: String::new(),
        });
        stored.settings.game_dirs.push(RegisteredGameDir {
            id: "d2".into(),
            path: format!("{}2\\minecraft", old_root.to_string_lossy()),
            label: "无关目录".into(),
            added_at: String::new(),
        });
        let changed = rewrite_migrated_state(&mut stored, &old_root, &expected_new);
        assert!(changed);
        assert_eq!(
            stored.settings.install_root,
            expected_new.join("minecraft").to_string_lossy().to_string()
        );
        assert_eq!(
            stored.background_file,
            expected_new.join("bg.png").to_string_lossy().to_string()
        );
        assert_eq!(
            stored.settings.game_dirs[0].path,
            expected_new.join("minecraft").to_string_lossy().to_string()
        );
        assert_eq!(
            stored.settings.game_dirs[1].path,
            format!("{}2\\minecraft", old_root.to_string_lossy())
        );

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn migrates_sibling_mc_launcher_in_place_under_portable_marker() {
        let base = std::env::temp_dir().join(format!("pizza-mig-port-{}", uuid::Uuid::new_v4()));
        let exe_dir = base.join("usb");
        let app_data = base.join("roaming");
        let old_root = exe_dir.join("MC Launcher");
        fs::create_dir_all(&old_root).unwrap();
        fs::create_dir_all(&app_data).unwrap();
        fs::write(exe_dir.join("portable.txt"), "").unwrap();
        fs::write(old_root.join("launcher.json"), "{}").unwrap();

        let (resolved, migrated) = resolve_data_root_for(Some(&exe_dir), &app_data);
        let expected_new = exe_dir.join("Pizza Launcher");
        assert_eq!(resolved, expected_new);
        assert_eq!(migrated.as_deref(), Some(old_root.as_path()));
        assert!(!old_root.exists());
        assert!(expected_new.join("launcher.json").exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn merges_and_archives_legacy_sibling_when_primary_already_exists() {
        let base = std::env::temp_dir().join(format!("pizza-mig-merge-{}", uuid::Uuid::new_v4()));
        let exe_dir = base.join("desktop");
        let primary = base.join("roaming").join("Pizza Launcher");
        let legacy_dir = exe_dir.join("MC Launcher");
        fs::create_dir_all(&legacy_dir).unwrap();
        fs::create_dir_all(&primary).unwrap();
        fs::create_dir_all(legacy_dir.join("skins")).unwrap();
        fs::write(legacy_dir.join("skins").join("custom.png"), b"png").unwrap();

        let mut legacy_state = StoredState::default();
        legacy_state.settings.game_dirs.push(RegisteredGameDir {
            id: "old-dir".into(),
            path: legacy_dir.join("minecraft").to_string_lossy().to_string(),
            label: "旧目录".into(),
            added_at: String::new(),
        });
        legacy_state.accounts.push(Account {
            id: "acc-legacy".into(),
            account_type: "offline".into(),
            name: "LegacyPlayer".into(),
            profile_id: "11111111111111111111111111111111".into(),
            skin: None,
            skin_model: None,
            local_skin: None,
            client_id: None,
            server: None,
            secret: None,
        });
        fs::write(
            legacy_dir.join("launcher.json"),
            serde_json::to_string_pretty(&legacy_state).unwrap(),
        )
        .unwrap();

        let mut primary_state = StoredState::default();
        primary_state.accounts.push(Account {
            id: "acc-new".into(),
            account_type: "offline".into(),
            name: "PrimaryPlayer".into(),
            profile_id: "22222222222222222222222222222222".into(),
            skin: None,
            skin_model: None,
            local_skin: None,
            client_id: None,
            server: None,
            secret: None,
        });

        let changed = merge_and_archive_legacy_sibling(&legacy_dir, &primary, &mut primary_state);
        assert!(changed);
        assert_eq!(primary_state.accounts.len(), 2);
        assert_eq!(primary_state.settings.game_dirs.len(), 1);
        assert_eq!(
            primary_state.settings.game_dirs[0].path,
            primary.join("minecraft").to_string_lossy().to_string()
        );
        assert!(primary.join("skins").join("custom.png").is_file());
        assert!(!legacy_dir.exists(), "desktop MC Launcher folder should be moved cleanly");
        assert!(primary.join("migrated-backup").join("MC Launcher").join("launcher.json").is_file());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn launch_settings_accept_both_numbers_and_numeric_strings() {
        let mut s = LaunchSettings::default();
        apply_setting(&mut s, "memoryMode", &json!("manual")).unwrap();
        apply_setting(&mut s, "memory", &json!("8")).unwrap();
        assert_eq!(s.memory, 8);
        apply_setting(&mut s, "memory", &json!(12)).unwrap();
        assert_eq!(s.memory, 12);

        apply_setting(&mut s, "windowMode", &json!("launcher")).unwrap();
        assert_eq!(s.window_mode, "launcher");
        apply_setting(&mut s, "windowWidth", &json!("1280")).unwrap();
        apply_setting(&mut s, "windowHeight", &json!("720")).unwrap();
        assert_eq!((s.window_width, s.window_height), (1280, 720));

        apply_setting(&mut s, "launchVisibility", &json!("hide")).unwrap();
        assert_eq!(s.launch_visibility, "hide");
        apply_setting(&mut s, "launchPriority", &json!("low")).unwrap();
        assert_eq!(s.launch_priority, "low");
        apply_setting(&mut s, "defaultIsolation", &json!("modded-preview")).unwrap();
        assert_eq!(s.default_isolation, "modded-preview");
        apply_setting(&mut s, "threads", &json!("32")).unwrap();
        assert_eq!(s.threads, 32);
        assert!(apply_setting(&mut s, "windowWidth", &json!("50")).is_err());
    }

    #[test]
    fn microsoft_account_skin_sync_adds_once_and_links_local_skin() {
        let tmp = std::env::temp_dir().join(format!("pizza-ms-skin-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();

        let mut png = Vec::new();
        png.extend_from_slice(b"\x89PNG\r\n\x1a\n");
        png.extend_from_slice(&13u32.to_be_bytes());
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&64u32.to_be_bytes());
        png.extend_from_slice(&64u32.to_be_bytes());
        png.extend_from_slice(&[8, 6, 0, 0, 0]);
        png.extend_from_slice(&[0u8; 4]);
        png.extend_from_slice(&[0, 0, 0, 0, b'I', b'E', b'N', b'D', 0, 0, 0, 0]);

        let mut stored = StoredState::default();
        stored.accounts.push(accounts::Account {
            id: "ms-1".into(),
            account_type: "microsoft".into(),
            name: "StevePro".into(),
            profile_id: "00000000000000000000000000000001".into(),
            skin: Some("https://textures.minecraft.net/texture/abc123".into()),
            skin_model: Some("slim".into()),
            local_skin: None,
            server: None,
            secret: None,
            client_id: None,
        });

        assert!(account_needs_microsoft_skin_sync(&stored.accounts[0], &stored.skin_library, &tmp).is_some());

        let item = skins::save_skin_bytes(&tmp, &png, "StevePro", "slim", "microsoft").unwrap();
        assert!(attach_synced_microsoft_skin(&mut stored, "ms-1", &item));
        assert_eq!(stored.skin_library.len(), 1);
        assert_eq!(stored.skin_library[0].source, "microsoft");
        assert_eq!(stored.skin_library[0].name, "StevePro");
        assert_eq!(
            stored.accounts[0]
                .local_skin
                .as_ref()
                .and_then(|v| v.get("id"))
                .and_then(|v| v.as_str()),
            Some(item.id.as_str())
        );

        // Once synced and file exists on disk, no redundant sync or duplicate entries
        assert!(account_needs_microsoft_skin_sync(&stored.accounts[0], &stored.skin_library, &tmp).is_none());
        assert!(!attach_synced_microsoft_skin(&mut stored, "ms-1", &item));
        assert_eq!(stored.skin_library.len(), 1);

        let _ = fs::remove_dir_all(&tmp);
    }
}
