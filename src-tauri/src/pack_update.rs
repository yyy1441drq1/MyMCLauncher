use crate::content::{curseforge_request, inspect_pack_file, modrinth_json, url_encode, MCIM_MIRROR};
use crate::download::{download_batch, make_http_client, DownloadArtifact};
use crate::installer::{self, InstallSpec};
use crate::jobs::JobHandle;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tokio::sync::oneshot;

pub const PACK_MANIFEST_FILE: &str = ".pizza-pack-manifest.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackOrigin {
    pub format: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackBackupMeta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release: Option<String>,
    pub version: String,
    pub created: String,
    #[serde(default)]
    pub dir: String,
    #[serde(default)]
    pub loader: String,
    #[serde(default)]
    pub loader_version: String,
    #[serde(default)]
    pub version_id: String,
    #[serde(default)]
    pub release_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackUpdateHint {
    pub version_id: String,
    pub number: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedFileEntry {
    pub path: String,
    pub sha1: String,
    pub size: u64,
    pub source: String, // "index" | "override"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_id: Option<String>,
    #[serde(default = "default_true")]
    pub required: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PackManifestFile {
    pub schema: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release_id: Option<String>,
    #[serde(default)]
    pub files: Vec<ManagedFileEntry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiffAction {
    Add,
    Replace,
    Remove,
    Conflict,
}

impl DiffAction {
    pub fn as_str(&self) -> &'static str {
        match self {
            DiffAction::Add => "add",
            DiffAction::Replace => "replace",
            DiffAction::Remove => "remove",
            DiffAction::Conflict => "conflict",
        }
    }
}

#[derive(Debug, Clone)]
pub struct DiffEntry {
    pub path: String,
    pub action: DiffAction,
    pub removes: bool,
    pub preserve_disabled: bool,
    pub old_disabled_path: Option<String>,
}

pub struct PendingReviewHandle {
    pub revision: String,
    pub tx: oneshot::Sender<Vec<String>>,
}

#[derive(Clone, Default)]
pub struct PackReviewBroker {
    pending: Arc<Mutex<HashMap<String, PendingReviewHandle>>>,
}

impl PackReviewBroker {
    pub fn register(&self, job_id: &str, revision: String) -> oneshot::Receiver<Vec<String>> {
        let (tx, rx) = oneshot::channel();
        if let Ok(mut g) = self.pending.lock() {
            g.insert(job_id.to_string(), PendingReviewHandle { revision, tx });
        }
        rx
    }

    pub fn confirm(&self, job_id: &str, revision: &str, use_new: Vec<String>) -> Result<(), String> {
        let entry = {
            let mut g = self.pending.lock().map_err(|_| "状态锁异常")?;
            match g.get(job_id) {
                Some(h) if h.revision == revision => g.remove(job_id),
                Some(_) => return Err("更新计划已过期，请重新查看更新变更".into()),
                None => return Err("该任务当前不在等待确认状态".into()),
            }
        };
        if let Some(h) = entry {
            let _ = h.tx.send(use_new);
        }
        Ok(())
    }

    pub fn remove(&self, job_id: &str) {
        if let Ok(mut g) = self.pending.lock() {
            g.remove(job_id);
        }
    }
}

pub fn normalize_rel(rel: &str) -> String {
    rel.replace('\\', "/").trim_start_matches('/').to_string()
}

pub fn is_user_protected_path(rel: &str) -> bool {
    let norm = normalize_rel(rel).to_ascii_lowercase();
    if norm.is_empty() || norm == PACK_MANIFEST_FILE {
        return true;
    }
    let protected_prefixes = [
        "saves/",
        "screenshots/",
        "logs/",
        "crash-reports/",
        "xaero/",
        "pcl/",
    ];
    if protected_prefixes.iter().any(|p| norm.starts_with(p)) {
        return true;
    }
    matches!(
        norm.as_str(),
        "options.txt"
            | "optionsof.txt"
            | "optionsshaders.txt"
            | "servers.dat"
            | "servers.dat_old"
            | "usercache.json"
            | "usernamecache.json"
    )
}

pub fn sha1_file_hex(path: &Path) -> Option<String> {
    let mut f = File::open(path).ok()?;
    let mut hasher = Sha1::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Some(hex::encode(hasher.finalize()))
}

pub fn sha1_bytes_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha1::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

pub fn load_pack_manifest(game_dir: &Path) -> PackManifestFile {
    let p = game_dir.join(PACK_MANIFEST_FILE);
    fs::read_to_string(p)
        .ok()
        .and_then(|raw| serde_json::from_str::<PackManifestFile>(&raw).ok())
        .unwrap_or_default()
}

pub fn save_pack_manifest(game_dir: &Path, mf: &PackManifestFile) -> Result<(), String> {
    fs::create_dir_all(game_dir).map_err(|e| e.to_string())?;
    let p = game_dir.join(PACK_MANIFEST_FILE);
    let tmp = game_dir.join(format!("{PACK_MANIFEST_FILE}.tmp"));
    let body = serde_json::to_string_pretty(mf).map_err(|e| e.to_string())?;
    fs::write(&tmp, body).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &p).map_err(|e| e.to_string())
}

/// Locate a managed file on disk, checking both `<rel>` and `<rel>.disabled` for `mods/` jars.
pub fn find_local_managed_file(game_dir: &Path, rel: &str) -> Option<(PathBuf, bool)> {
    let norm = normalize_rel(rel);
    let exact = game_dir.join(&norm);
    if exact.is_file() {
        return Some((exact, false));
    }
    if norm.to_ascii_lowercase().starts_with("mods/") {
        let dis = game_dir.join(format!("{norm}.disabled"));
        if dis.is_file() {
            return Some((dis, true));
        }
    }
    None
}

/// Compute a 3-way diff between `old_manifest`, actual `game_dir` on disk, and `new_entries`.
pub fn compute_three_way_diff(
    game_dir: &Path,
    old_manifest: &PackManifestFile,
    new_entries: &[ManagedFileEntry],
) -> Vec<DiffEntry> {
    let mut old_by_path: HashMap<String, &ManagedFileEntry> = HashMap::new();
    let mut old_disabled_by_project: HashMap<String, String> = HashMap::new();
    for entry in &old_manifest.files {
        let norm = normalize_rel(&entry.path);
        if is_user_protected_path(&norm) {
            continue;
        }
        old_by_path.insert(norm.to_ascii_lowercase(), entry);
        if let Some(ref pid) = entry.project_id {
            if let Some((_, true)) = find_local_managed_file(game_dir, &norm) {
                old_disabled_by_project.insert(pid.clone(), norm);
            }
        }
    }

    let mut new_by_path: HashMap<String, &ManagedFileEntry> = HashMap::new();
    for entry in new_entries {
        let norm = normalize_rel(&entry.path);
        if is_user_protected_path(&norm) {
            continue;
        }
        new_by_path.insert(norm.to_ascii_lowercase(), entry);
    }

    let mut diffs: Vec<DiffEntry> = Vec::new();
    let mut handled_old: HashSet<String> = HashSet::new();

    // 1. Evaluate all new entries
    for new_e in new_entries {
        let norm = normalize_rel(&new_e.path);
        if is_user_protected_path(&norm) {
            continue;
        }
        let key = norm.to_ascii_lowercase();
        let old_opt = old_by_path.get(&key).copied();
        if old_opt.is_some() {
            handled_old.insert(key.clone());
        }

        let local = find_local_managed_file(game_dir, &norm);
        let local_sha1 = local.as_ref().and_then(|(p, _)| sha1_file_hex(p));
        let local_disabled = local.as_ref().map(|(_, d)| *d).unwrap_or(false);

        // Track disabled state across renamed mods sharing the same project_id
        let renamed_disabled_old = if old_opt.is_none() {
            new_e
                .project_id
                .as_ref()
                .and_then(|pid| old_disabled_by_project.get(pid).cloned())
        } else {
            None
        };

        match old_opt {
            None => {
                // Brand new file in the new pack
                match (&local, &local_sha1) {
                    (None, _) => {
                        diffs.push(DiffEntry {
                            path: norm,
                            action: DiffAction::Add,
                            removes: false,
                            preserve_disabled: renamed_disabled_old.is_some(),
                            old_disabled_path: renamed_disabled_old,
                        });
                    }
                    (Some(_), Some(lsha))
                        if !new_e.sha1.is_empty() && lsha.eq_ignore_ascii_case(&new_e.sha1) =>
                    {
                        // Already identical on disk
                    }
                    (Some(_), _) => {
                        // User already has a custom file at this path
                        diffs.push(DiffEntry {
                            path: norm,
                            action: DiffAction::Conflict,
                            removes: false,
                            preserve_disabled: local_disabled,
                            old_disabled_path: None,
                        });
                    }
                }
            }
            Some(old_e) => {
                let upstream_unchanged =
                    !old_e.sha1.is_empty() && old_e.sha1.eq_ignore_ascii_case(&new_e.sha1);
                if upstream_unchanged {
                    // Author did not modify this file: preserve user's edits/disabled state!
                    if local.is_none() && new_e.required {
                        diffs.push(DiffEntry {
                            path: norm,
                            action: DiffAction::Add,
                            removes: false,
                            preserve_disabled: false,
                            old_disabled_path: None,
                        });
                    }
                } else {
                    // Author updated this file
                    match (&local, &local_sha1) {
                        (None, _) => {
                            diffs.push(DiffEntry {
                                path: norm,
                                action: DiffAction::Add,
                                removes: false,
                                preserve_disabled: false,
                                old_disabled_path: None,
                            });
                        }
                        (Some(_), Some(lsha))
                            if !new_e.sha1.is_empty() && lsha.eq_ignore_ascii_case(&new_e.sha1) =>
                        {
                            // Local already matches new upstream
                        }
                        (Some(_), Some(lsha))
                            if old_e.sha1.is_empty() || lsha.eq_ignore_ascii_case(&old_e.sha1) =>
                        {
                            // Local untouched from old baseline -> clean replace (preserving .disabled)
                            diffs.push(DiffEntry {
                                path: norm,
                                action: DiffAction::Replace,
                                removes: false,
                                preserve_disabled: local_disabled,
                                old_disabled_path: None,
                            });
                        }
                        (Some(_), _) => {
                            // Both author and user modified this file -> ask user!
                            diffs.push(DiffEntry {
                                path: norm,
                                action: DiffAction::Conflict,
                                removes: false,
                                preserve_disabled: local_disabled,
                                old_disabled_path: None,
                            });
                        }
                    }
                }
            }
        }
    }

    // 2. Evaluate removed files (in Old, absent in New)
    for old_e in &old_manifest.files {
        let norm = normalize_rel(&old_e.path);
        if is_user_protected_path(&norm) {
            continue;
        }
        let key = norm.to_ascii_lowercase();
        if handled_old.contains(&key) || new_by_path.contains_key(&key) {
            continue;
        }
        let Some((local_path, local_disabled)) = find_local_managed_file(game_dir, &norm) else {
            continue;
        };
        let local_sha1 = sha1_file_hex(&local_path);
        let unchanged = match (&local_sha1, old_e.sha1.is_empty()) {
            (_, true) => true,
            (Some(lsha), false) => lsha.eq_ignore_ascii_case(&old_e.sha1),
            (None, false) => false,
        };
        if unchanged {
            diffs.push(DiffEntry {
                path: norm,
                action: DiffAction::Remove,
                removes: true,
                preserve_disabled: local_disabled,
                old_disabled_path: None,
            });
        } else {
            diffs.push(DiffEntry {
                path: norm,
                action: DiffAction::Conflict,
                removes: true,
                preserve_disabled: local_disabled,
                old_disabled_path: None,
            });
        }
    }

    diffs.sort_by(|a, b| a.path.cmp(&b.path));
    diffs
}

pub fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("创建目录失败: {e}"))?;
    let rd = fs::read_dir(src).map_err(|e| format!("读取目录失败: {e}"))?;
    for entry in rd.flatten() {
        let from = entry.path();
        let to = dst.join(entry.file_name());
        let ft = entry.file_type().map_err(|e| e.to_string())?;
        if ft.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else if ft.is_file() {
            fs::copy(&from, &to).map_err(|e| format!("复制文件失败 ({}): {e}", from.display()))?;
        }
    }
    Ok(())
}

/// Create a restorable backup snapshot of an instance before upgrading.
pub fn create_pack_backup(
    data_root: &Path,
    instance_id: &str,
    game_dir: &Path,
    prev_release: Option<String>,
    prev_release_id: Option<String>,
    prev_version: &str,
    prev_loader: &str,
    prev_loader_version: &str,
    prev_version_id: &str,
) -> Result<PackBackupMeta, String> {
    let backups_root = data_root.join("pack-backups").join(instance_id);
    let next_dir = backups_root.join(format!("snap-{}", chrono::Utc::now().timestamp_millis()));
    copy_dir_recursive(game_dir, &next_dir)?;

    // Prune older snapshots for this instance to avoid unbounded disk growth (keep latest 1)
    if let Ok(rd) = fs::read_dir(&backups_root) {
        for entry in rd.flatten() {
            let p = entry.path();
            if p != next_dir && p.is_dir() {
                let _ = fs::remove_dir_all(&p);
            }
        }
    }

    Ok(PackBackupMeta {
        release: prev_release,
        version: prev_version.to_string(),
        created: chrono::Utc::now().to_rfc3339(),
        dir: next_dir.to_string_lossy().to_string(),
        loader: prev_loader.to_string(),
        loader_version: prev_loader_version.to_string(),
        version_id: prev_version_id.to_string(),
        release_id: prev_release_id,
    })
}

/// Swap current instance contents with a previously created backup snapshot, returning the new backup pointing to the pre-restore state.
pub fn restore_pack_backup(
    data_root: &Path,
    instance_id: &str,
    game_dir: &Path,
    backup: &PackBackupMeta,
    current_release: Option<String>,
    current_release_id: Option<String>,
    current_version: &str,
    current_loader: &str,
    current_loader_version: &str,
    current_version_id: &str,
) -> Result<PackBackupMeta, String> {
    let backup_dir = PathBuf::from(&backup.dir);
    if !backup_dir.is_dir() {
        return Err("备份目录不存在或已被清理，无法恢复".into());
    }
    let backups_root = data_root.join("pack-backups").join(instance_id);
    let swap_dir = backups_root.join(format!("swap-{}", chrono::Utc::now().timestamp_millis()));
    copy_dir_recursive(game_dir, &swap_dir)?;

    // Replace game_dir contents with backup_dir, rolling back from swap_dir on error
    let replace_result = (|| -> Result<(), String> {
        if let Ok(rd) = fs::read_dir(game_dir) {
            for entry in rd.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    fs::remove_dir_all(&p).map_err(|e| format!("清理旧目录失败: {e}"))?;
                } else {
                    fs::remove_file(&p).map_err(|e| format!("清理旧文件失败: {e}"))?;
                }
            }
        }
        copy_dir_recursive(&backup_dir, game_dir)?;
        Ok(())
    })();

    if let Err(err) = replace_result {
        // Atomic rollback from swap_dir
        let _ = copy_dir_recursive(&swap_dir, game_dir);
        let _ = fs::remove_dir_all(&swap_dir);
        return Err(format!("恢复备份失败（已回滚原状）：{err}"));
    }

    let _ = fs::remove_dir_all(&backup_dir);
    Ok(PackBackupMeta {
        release: current_release,
        version: current_version.to_string(),
        created: chrono::Utc::now().to_rfc3339(),
        dir: swap_dir.to_string_lossy().to_string(),
        loader: current_loader.to_string(),
        loader_version: current_loader_version.to_string(),
        version_id: current_version_id.to_string(),
        release_id: current_release_id,
    })
}

/// Apply a verified 3-way diff from a staged directory to `game_dir` with automatic rollback on any I/O failure.
pub fn apply_staged_diff_atomic(
    game_dir: &Path,
    staging_dir: &Path,
    diffs: &[DiffEntry],
    use_new_conflicts: &HashSet<String>,
    new_manifest: &PackManifestFile,
) -> Result<(), String> {
    let tx_backup = staging_dir.join("__tx_rollback");
    fs::create_dir_all(&tx_backup).map_err(|e| e.to_string())?;
    let mut touched: Vec<(PathBuf, Option<PathBuf>)> = Vec::new();

    let backup_before_touch = |target: &Path, touched: &mut Vec<(PathBuf, Option<PathBuf>)>| -> Result<(), String> {
        if target.exists() {
            let rel = target.strip_prefix(game_dir).unwrap_or(target);
            let bpath = tx_backup.join(rel);
            if let Some(p) = bpath.parent() {
                fs::create_dir_all(p).map_err(|e| e.to_string())?;
            }
            fs::copy(target, &bpath).map_err(|e| format!("事务备份失败: {e}"))?;
            touched.push((target.to_path_buf(), Some(bpath)));
        } else {
            touched.push((target.to_path_buf(), None));
        }
        Ok(())
    };

    let apply_res: Result<(), String> = (|| {
        for d in diffs {
            let apply_this = match d.action {
                DiffAction::Add | DiffAction::Replace | DiffAction::Remove => true,
                DiffAction::Conflict => use_new_conflicts.contains(&d.path),
            };
            if !apply_this {
                continue;
            }

            if d.removes {
                if let Some((local_path, _)) = find_local_managed_file(game_dir, &d.path) {
                    backup_before_touch(&local_path, &mut touched)?;
                    fs::remove_file(&local_path).map_err(|e| format!("删除旧文件失败: {e}"))?;
                }
                continue;
            }

            // If this replaces a disabled renamed mod, remove the old disabled file cleanly
            if let Some(ref old_dis) = d.old_disabled_path {
                if let Some((old_p, _)) = find_local_managed_file(game_dir, old_dis) {
                    backup_before_touch(&old_p, &mut touched)?;
                    fs::remove_file(&old_p).map_err(|e| format!("移除旧改名模组失败: {e}"))?;
                }
            }

            let src = staging_dir.join("files").join(&d.path);
            if !src.is_file() {
                continue;
            }
            let dest_rel = if d.preserve_disabled && d.path.to_ascii_lowercase().starts_with("mods/") {
                format!("{}.disabled", d.path)
            } else {
                d.path.clone()
            };
            let dest = game_dir.join(&dest_rel);
            backup_before_touch(&dest, &mut touched)?;
            if let Some(parent) = dest.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            fs::copy(&src, &dest).map_err(|e| format!("写入更新文件失败 ({}): {e}", d.path))?;
        }

        // Write updated manifest (also transactionally backed up)
        let mf_path = game_dir.join(PACK_MANIFEST_FILE);
        backup_before_touch(&mf_path, &mut touched)?;
        save_pack_manifest(game_dir, new_manifest)?;
        Ok(())
    })();

    if let Err(err) = apply_res {
        // Rollback every touched file in reverse order
        for (target, backup_opt) in touched.into_iter().rev() {
            match backup_opt {
                Some(bpath) => {
                    if let Some(p) = target.parent() {
                        let _ = fs::create_dir_all(p);
                    }
                    let _ = fs::copy(&bpath, &target);
                }
                None => {
                    let _ = fs::remove_file(&target);
                }
            }
        }
        return Err(err);
    }

    Ok(())
}

pub struct PreparedPackArchive {
    #[allow(dead_code)]
    pub format: String,
    #[allow(dead_code)]
    pub name: String,
    pub release: Option<String>,
    pub mc_version: String,
    pub loader: String,
    pub loader_version: String,
    pub managed_entries: Vec<ManagedFileEntry>,
    pub downloads: Vec<(String, DownloadArtifact)>,
    pub override_prefixes: Vec<String>,
}

/// Parse an `.mrpack` or CurseForge `.zip` archive into a complete list of managed files + download specs.
pub async fn inspect_and_plan_archive(
    archive_path: &Path,
    staging_files_dir: &Path,
    prefer_mirror: bool,
    job: &JobHandle,
) -> Result<PreparedPackArchive, String> {
    let meta = inspect_pack_file(archive_path)?;
    let format = meta
        .get("format")
        .and_then(|v| v.as_str())
        .unwrap_or("mrpack")
        .to_string();
    let name = meta
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("整合包")
        .to_string();
    let release = meta
        .get("release")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(String::from);
    let mc_version = meta
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let loader = meta
        .get("loader")
        .and_then(|v| v.as_str())
        .unwrap_or("vanilla")
        .to_string();
    let loader_version = meta
        .get("loaderVersion")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let client = make_http_client();
    let mut managed_entries: Vec<ManagedFileEntry> = Vec::new();
    let mut downloads: Vec<(String, DownloadArtifact)> = Vec::new();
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
                let Some(rel_raw) = f.get("path").and_then(|v| v.as_str()) else {
                    continue;
                };
                if rel_raw.contains("..") || Path::new(rel_raw).is_absolute() {
                    continue;
                }
                let rel = normalize_rel(rel_raw);
                if is_user_protected_path(&rel) {
                    continue;
                }
                let mut urls: Vec<String> = f
                    .get("downloads")
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().filter_map(|u| u.as_str().map(String::from)).collect())
                    .unwrap_or_default();
                if urls.is_empty() {
                    continue;
                }
                let project_id = urls.first().and_then(|u| {
                    // https://cdn.modrinth.com/data/<project_id>/versions/...
                    u.split("/data/").nth(1).and_then(|rest| rest.split('/').next()).map(String::from)
                });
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
                let sha1 = f
                    .get("hashes")
                    .and_then(|h| h.get("sha1"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let size = f.get("fileSize").and_then(|v| v.as_u64()).unwrap_or(0);
                let required = f
                    .get("env")
                    .and_then(|e| e.get("client"))
                    .and_then(|v| v.as_str())
                    != Some("optional");
                managed_entries.push(ManagedFileEntry {
                    path: rel.clone(),
                    sha1: sha1.clone(),
                    size,
                    source: "index".into(),
                    project_id,
                    file_id: None,
                    required,
                });
                downloads.push((
                    rel.clone(),
                    DownloadArtifact {
                        urls,
                        target: staging_files_dir.join(&rel),
                        sha1: if sha1.is_empty() { None } else { Some(sha1) },
                        sha256: None,
                        size: if size > 0 { Some(size) } else { None },
                        verify_zip: false,
                        candidates: vec![],
                    },
                ));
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
        let file_ids: Vec<(u64, u64, bool)> = mf
            .get("files")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|r| {
                        let fid = r.get("fileID").and_then(|v| v.as_u64())?;
                        let pid = r.get("projectID").and_then(|v| v.as_u64()).unwrap_or(0);
                        let req = r.get("required").and_then(|v| v.as_bool()).unwrap_or(true);
                        if req { Some((pid, fid, req)) } else { None }
                    })
                    .collect()
            })
            .unwrap_or_default();

        if !file_ids.is_empty() {
            job.report_percent("解析 CurseForge 整合包清单", 15, 0, None);
            let pid_map: HashMap<u64, u64> = file_ids.iter().map(|&(p, f, _)| (f, p)).collect();
            let raw_ids: Vec<u64> = file_ids.iter().map(|&(_, f, _)| f).collect();
            for chunk in raw_ids.chunks(80) {
                let resp = curseforge_request(&client, "/mods/files", Some(json!({ "fileIds": chunk }))).await?;
                if let Some(arr) = resp.get("data").and_then(|v| v.as_array()) {
                    for row in arr {
                        let Some(fname) = row.get("fileName").and_then(|v| v.as_str()) else {
                            continue;
                        };
                        let fid = row.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
                        let pid = row
                            .get("modId")
                            .and_then(|v| v.as_u64())
                            .or_else(|| pid_map.get(&fid).copied())
                            .unwrap_or(0);
                        let dl_url = row
                            .get("downloadUrl")
                            .and_then(|v| v.as_str())
                            .map(String::from)
                            .or_else(|| {
                                if fid == 0 {
                                    return None;
                                }
                                let hi = fid / 1000;
                                let lo = fid % 1000;
                                Some(format!(
                                    "https://edge.forgecdn.net/files/{hi}/{lo}/{}",
                                    url_encode(fname)
                                ))
                            });
                        let Some(url) = dl_url else { continue };
                        let folder = if fname.ends_with(".jar") { "mods" } else { "resourcepacks" };
                        let rel = format!("{folder}/{fname}");
                        if is_user_protected_path(&rel) {
                            continue;
                        }
                        let sha1 = row
                            .get("hashes")
                            .and_then(|v| v.as_array())
                            .and_then(|h| {
                                h.iter()
                                    .find(|x| x.get("algo").and_then(|a| a.as_u64()) == Some(1))
                                    .and_then(|x| x.get("value").and_then(|v| v.as_str()))
                            })
                            .unwrap_or("")
                            .to_string();
                        let size = row.get("fileLength").and_then(|v| v.as_u64()).unwrap_or(0);
                        managed_entries.push(ManagedFileEntry {
                            path: rel.clone(),
                            sha1: sha1.clone(),
                            size,
                            source: "index".into(),
                            project_id: if pid > 0 { Some(format!("cf:{pid}")) } else { None },
                            file_id: if fid > 0 { Some(fid.to_string()) } else { None },
                            required: true,
                        });
                        downloads.push((
                            rel.clone(),
                            DownloadArtifact {
                                urls: vec![url],
                                target: staging_files_dir.join(&rel),
                                sha1: if sha1.is_empty() { None } else { Some(sha1) },
                                sha256: None,
                                size: if size > 0 { Some(size) } else { None },
                                verify_zip: false,
                                candidates: vec![],
                            },
                        ));
                    }
                }
            }
        }
    }

    // Hash all override entries directly from the archive without touching game_dir
    {
        let f = File::open(archive_path).map_err(|e| e.to_string())?;
        let mut archive = zip::ZipArchive::new(f).map_err(|e| e.to_string())?;
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
            if entry.is_dir() {
                continue;
            }
            let entry_name = entry.name().replace('\\', "/");
            for prefix in &override_prefixes {
                if let Some(rel_raw) = entry_name.strip_prefix(prefix.as_str()) {
                    if rel_raw.is_empty() || rel_raw.contains("..") || Path::new(rel_raw).is_absolute() {
                        continue;
                    }
                    let rel = normalize_rel(rel_raw);
                    if is_user_protected_path(&rel) {
                        continue;
                    }
                    let mut buf = Vec::new();
                    entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
                    let sha1 = sha1_bytes_hex(&buf);
                    let size = buf.len() as u64;
                    managed_entries.retain(|m| !m.path.eq_ignore_ascii_case(&rel));
                    managed_entries.push(ManagedFileEntry {
                        path: rel,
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

    Ok(PreparedPackArchive {
        format,
        name,
        release,
        mc_version,
        loader,
        loader_version,
        managed_entries,
        downloads,
        override_prefixes,
    })
}

pub struct UpgradedPackResult {
    pub version: String,
    pub loader: String,
    pub loader_version: String,
    pub profile: String,
    pub release: Option<String>,
    pub backup: PackBackupMeta,
}

/// Full in-place modpack upgrade pipeline:
/// 1. Parse new archive & compute 3-way diff against `.pizza-pack-manifest.json` + local disk
/// 2. If any conflicts exist, pause job in `packReview` state and await user selection via `PackReviewBroker`
/// 3. Download only changed/added index files (reusing matching local files by SHA-1) + extract overrides into staging
/// 4. Install/update Minecraft + loader if MC version or loader changed
/// 5. Create restorable `PackBackupMeta`, then atomically apply diff with transaction rollback on failure
#[allow(clippy::too_many_arguments)]
pub async fn run_in_place_pack_upgrade(
    instance_id: &str,
    game_dir: &Path,
    mc_root: &Path,
    target_dir: Option<&Path>,
    current_version: &str,
    current_loader: &str,
    current_loader_version: &str,
    current_version_id: &str,
    current_release: Option<String>,
    current_release_id: Option<String>,
    archive_path: &Path,
    new_release_override: Option<String>,
    new_release_id: Option<String>,
    data_root: &Path,
    reuse_roots: &[PathBuf],
    prefer_mirror: bool,
    threads: usize,
    java_override: &str,
    broker: &PackReviewBroker,
    job: &JobHandle,
) -> Result<UpgradedPackResult, String> {
    let staging_dir = data_root
        .join("cache")
        .join("pack-staging")
        .join(format!("{}-{}", instance_id, chrono::Utc::now().timestamp_millis()));
    let staging_files = staging_dir.join("files");
    fs::create_dir_all(&staging_files).map_err(|e| e.to_string())?;

    let result = (async {
        job.report_percent("正在分析整合包变更", 10, 0, None);
        let plan = inspect_and_plan_archive(archive_path, &staging_files, prefer_mirror, job).await?;
        let old_manifest = load_pack_manifest(game_dir);
        let diffs = compute_three_way_diff(game_dir, &old_manifest, &plan.managed_entries);

        let after_label = new_release_override
            .clone()
            .or_else(|| plan.release.clone())
            .unwrap_or_else(|| plan.mc_version.clone());
        let before_label = current_release
            .clone()
            .unwrap_or_else(|| current_version.to_string());

        let has_conflicts = diffs.iter().any(|d| d.action == DiffAction::Conflict);
        let mut use_new_set: HashSet<String> = HashSet::new();

        if has_conflicts {
            let revision = uuid::Uuid::new_v4().to_string();
            let planned_bytes: u64 = plan
                .managed_entries
                .iter()
                .filter(|m| diffs.iter().any(|d| d.path == m.path && !d.removes))
                .map(|m| m.size)
                .sum();
            let entries_json: Vec<Value> = diffs
                .iter()
                .map(|d| {
                    json!({
                        "name": d.path,
                        "action": d.action.as_str(),
                        "removes": d.removes,
                    })
                })
                .collect();
            let review_payload = json!({
                "revision": revision,
                "plannedBytes": planned_bytes,
                "before": before_label,
                "after": after_label,
                "entries": entries_json,
            });
            let rx = broker.register(job.job_id(), revision);
            job.set_pack_review(Some(review_payload), Some("检测到本地修改，等待确认变更"));

            let token = job.token();
            let chosen = tokio::select! {
                res = rx => res.map_err(|_| "更新确认已取消".to_string())?,
                _ = async {
                    loop {
                        if token.is_cancelled() {
                            break;
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(120)).await;
                    }
                } => {
                    broker.remove(job.job_id());
                    return Err("任务已取消".into());
                }
            };
            broker.remove(job.job_id());
            job.set_pack_review(None, Some("已确认变更，开始准备新版文件"));
            for path in chosen {
                use_new_set.insert(normalize_rel(&path));
            }
        }

        // Determine which paths actually need to be materialized in staging
        let needed_paths: HashSet<String> = diffs
            .iter()
            .filter(|d| !d.removes && (d.action != DiffAction::Conflict || use_new_set.contains(&d.path)))
            .map(|d| d.path.clone())
            .collect();

        // Reuse matching local files by SHA-1 to skip redundant network downloads
        let mut to_download: Vec<DownloadArtifact> = Vec::new();
        for (rel, art) in plan.downloads {
            if !needed_paths.contains(&rel) {
                continue;
            }
            if let Some(ref want_sha1) = art.sha1 {
                if let Some((local_p, _)) = find_local_managed_file(game_dir, &rel) {
                    if sha1_file_hex(&local_p)
                        .map(|h| h.eq_ignore_ascii_case(want_sha1))
                        .unwrap_or(false)
                    {
                        if let Some(p) = art.target.parent() {
                            let _ = fs::create_dir_all(p);
                        }
                        if fs::copy(&local_p, &art.target).is_ok() {
                            continue;
                        }
                    }
                }
            }
            to_download.push(art);
        }

        // Step 1: Ensure MC + loader matches new pack (if changed)
        let needs_game_install = !plan.mc_version.is_empty()
            && (plan.mc_version != current_version
                || plan.loader != current_loader
                || (!plan.loader_version.is_empty() && plan.loader_version != current_loader_version));

        let (final_version, final_loader, final_loader_ver, final_profile) = if needs_game_install {
            job.report_percent("更新游戏核心与加载器", 25, 0, None);
            let spec = InstallSpec {
                version: plan.mc_version.clone(),
                loader: plan.loader.clone(),
                loader_version: plan.loader_version.clone(),
                dir_path: target_dir.map(|p| p.to_path_buf()),
                java_override: java_override.to_string(),
                optifine_file: None,
            };
            let mut reuse = reuse_roots.to_vec();
            reuse.push(mc_root.to_path_buf());
            let installed =
                installer::install_game(&spec, data_root, &reuse, prefer_mirror, threads, job).await?;
            (
                plan.mc_version.clone(),
                plan.loader.clone(),
                installed.loader_version,
                installed.profile,
            )
        } else {
            (
                current_version.to_string(),
                current_loader.to_string(),
                current_loader_version.to_string(),
                current_version_id.to_string(),
            )
        };

        // Step 2: Download only changed/new files into staging
        if !to_download.is_empty() {
            let client = make_http_client();
            let j = job.clone();
            download_batch(&client, to_download, threads, job.token(), move |p| {
                j.report_transfer(
                    Some("下载整合包更新文件"),
                    p.bytes,
                    p.total,
                    p.speed,
                    Some(p.remaining),
                );
            })
            .await?;
        }

        // Step 3: Extract needed overrides into staging
        job.report_percent("解压新版配置文件", 88, 0, None);
        {
            let f = File::open(archive_path).map_err(|e| e.to_string())?;
            let mut archive = zip::ZipArchive::new(f).map_err(|e| e.to_string())?;
            for i in 0..archive.len() {
                let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
                if entry.is_dir() {
                    continue;
                }
                let entry_name = entry.name().replace('\\', "/");
                for prefix in &plan.override_prefixes {
                    if let Some(rel_raw) = entry_name.strip_prefix(prefix.as_str()) {
                        let rel = normalize_rel(rel_raw);
                        if !needed_paths.contains(&rel) {
                            continue;
                        }
                        let dest = staging_files.join(&rel);
                        if let Some(parent) = dest.parent() {
                            let _ = fs::create_dir_all(parent);
                        }
                        let mut out = File::create(&dest).map_err(|e| e.to_string())?;
                        std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
                    }
                }
            }
        }

        // Step 4: Create user-restorable backup snapshot before touching game_dir
        job.report_percent("备份当前整合包", 93, 0, None);
        let backup = create_pack_backup(
            data_root,
            instance_id,
            game_dir,
            current_release,
            current_release_id,
            current_version,
            current_loader,
            current_loader_version,
            current_version_id,
        )?;

        // Step 5: Atomically apply diff + write new baseline manifest
        job.report_percent("应用整合包更新", 97, 0, None);
        let new_manifest = PackManifestFile {
            schema: 1,
            release_id: new_release_id.or_else(|| Some(after_label.clone())),
            files: plan.managed_entries,
        };
        apply_staged_diff_atomic(game_dir, &staging_dir, &diffs, &use_new_set, &new_manifest)?;

        job.report_percent("整合包更新完成", 100, 0, Some(0));
        Ok(UpgradedPackResult {
            version: final_version,
            loader: final_loader,
            loader_version: final_loader_ver,
            profile: final_profile,
            release: Some(after_label),
            backup,
        })
    })
    .await;

    let _ = fs::remove_dir_all(&staging_dir);
    result
}

/// Fetch all published versions of a modpack project (Modrinth or CurseForge) sorted newest-first.
pub async fn fetch_pack_versions(
    platform: &str,
    project_id: &str,
    prefer_mirror: bool,
) -> Result<Value, String> {
    let client = make_http_client();
    if platform == "curseforge" {
        let resp = curseforge_request(
            &client,
            &format!("/mods/{project_id}/files?pageSize=50"),
            None,
        )
        .await?;
        let arr = resp
            .get("data")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let mut versions: Vec<Value> = arr
            .iter()
            .filter_map(|row| {
                let id = row.get("id").and_then(|v| v.as_u64())?.to_string();
                let number = row
                    .get("displayName")
                    .and_then(|v| v.as_str())
                    .or_else(|| row.get("fileName").and_then(|v| v.as_str()))
                    .unwrap_or(&id)
                    .to_string();
                let rtype = match row.get("releaseType").and_then(|v| v.as_u64()).unwrap_or(1) {
                    2 => "beta",
                    3 => "alpha",
                    _ => "release",
                };
                let updated = row
                    .get("fileDate")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let downloads = row.get("downloadCount").and_then(|v| v.as_u64()).unwrap_or(0);
                let raw_gv: Vec<String> = row
                    .get("gameVersions")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                    .unwrap_or_default();
                let mut games = Vec::new();
                let mut loaders = Vec::new();
                for gv in raw_gv {
                    let low = gv.to_ascii_lowercase();
                    if matches!(low.as_str(), "fabric" | "forge" | "neoforge" | "quilt") {
                        loaders.push(low);
                    } else if gv.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false) {
                        games.push(gv);
                    }
                }
                let downloadable = row
                    .get("downloadUrl")
                    .and_then(|v| v.as_str())
                    .map(|s| !s.is_empty())
                    .unwrap_or(false);
                Some(json!({
                    "id": id,
                    "name": number,
                    "number": number,
                    "type": rtype,
                    "games": games,
                    "loaders": loaders,
                    "updated": updated,
                    "downloads": downloads,
                    "downloadable": downloadable,
                }))
            })
            .collect();
        versions.sort_by(|a, b| {
            let da = a.get("updated").and_then(|v| v.as_str()).unwrap_or("");
            let db = b.get("updated").and_then(|v| v.as_str()).unwrap_or("");
            db.cmp(da)
        });
        return Ok(Value::Array(versions));
    }

    let raw = modrinth_json(&client, &format!("/project/{project_id}/version"), prefer_mirror).await?;
    let arr = raw.as_array().cloned().unwrap_or_default();
    let mut versions: Vec<Value> = arr
        .iter()
        .filter_map(|row| {
            let id = row.get("id").and_then(|v| v.as_str())?.to_string();
            let number = row
                .get("version_number")
                .and_then(|v| v.as_str())
                .or_else(|| row.get("name").and_then(|v| v.as_str()))
                .unwrap_or(&id)
                .to_string();
            let name = row
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or(&number)
                .to_string();
            let rtype = row
                .get("version_type")
                .and_then(|v| v.as_str())
                .unwrap_or("release");
            let games: Vec<String> = row
                .get("game_versions")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                .unwrap_or_default();
            let loaders: Vec<String> = row
                .get("loaders")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                .unwrap_or_default();
            let updated = row
                .get("date_published")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let downloads = row.get("downloads").and_then(|v| v.as_u64()).unwrap_or(0);
            let downloadable = row
                .get("files")
                .and_then(|v| v.as_array())
                .map(|a| !a.is_empty())
                .unwrap_or(false);
            Some(json!({
                "id": id,
                "name": name,
                "number": number,
                "type": rtype,
                "games": games,
                "loaders": loaders,
                "updated": updated,
                "downloads": downloads,
                "downloadable": downloadable,
            }))
        })
        .collect();
    versions.sort_by(|a, b| {
        let da = a.get("updated").and_then(|v| v.as_str()).unwrap_or("");
        let db = b.get("updated").and_then(|v| v.as_str()).unwrap_or("");
        db.cmp(da)
    });
    Ok(Value::Array(versions))
}

/// Fetch release changelog & metadata for a specific modpack version.
pub async fn fetch_pack_release(
    platform: &str,
    project_id: &str,
    version_id: &str,
    prefer_mirror: bool,
) -> Result<Value, String> {
    let client = make_http_client();
    if platform == "curseforge" {
        let meta_resp = curseforge_request(
            &client,
            &format!("/mods/{project_id}/files/{version_id}"),
            None,
        )
        .await?;
        let row = meta_resp.get("data").cloned().unwrap_or(Value::Null);
        let cl_resp = curseforge_request(
            &client,
            &format!("/mods/{project_id}/files/{version_id}/changelog"),
            None,
        )
        .await
        .ok();
        let changelog = cl_resp
            .and_then(|v| v.get("data").and_then(|d| d.as_str()).map(String::from))
            .unwrap_or_default();
        let number = row
            .get("displayName")
            .and_then(|v| v.as_str())
            .or_else(|| row.get("fileName").and_then(|v| v.as_str()))
            .unwrap_or(version_id)
            .to_string();
        let updated = row
            .get("fileDate")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let raw_gv: Vec<String> = row
            .get("gameVersions")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
            .unwrap_or_default();
        let mut games = Vec::new();
        let mut loaders = Vec::new();
        for gv in raw_gv {
            let low = gv.to_ascii_lowercase();
            if matches!(low.as_str(), "fabric" | "forge" | "neoforge" | "quilt") {
                loaders.push(low);
            } else if gv.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false) {
                games.push(gv);
            }
        }
        return Ok(json!({
            "id": version_id,
            "number": number,
            "games": games,
            "loaders": loaders,
            "updated": updated,
            "changelog": changelog,
            "format": "html",
        }));
    }

    let row = modrinth_json(&client, &format!("/version/{version_id}"), prefer_mirror).await?;
    let number = row
        .get("version_number")
        .and_then(|v| v.as_str())
        .or_else(|| row.get("name").and_then(|v| v.as_str()))
        .unwrap_or(version_id)
        .to_string();
    let changelog = row
        .get("changelog")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let updated = row
        .get("date_published")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let games: Vec<String> = row
        .get("game_versions")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
        .unwrap_or_default();
    let loaders: Vec<String> = row
        .get("loaders")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
        .unwrap_or_default();
    Ok(json!({
        "id": version_id,
        "number": number,
        "games": games,
        "loaders": loaders,
        "updated": updated,
        "changelog": changelog,
        "format": "markdown",
    }))
}

/// Check if a newer stable release exists for an instance's bound modpack (matching loader).
pub async fn check_single_pack_update(
    pack: &PackOrigin,
    current_loader: &str,
    prefer_mirror: bool,
) -> Option<PackUpdateHint> {
    let platform = pack.platform.as_deref()?;
    let project = pack.project.as_deref()?;
    let current_id = pack.release_id.as_deref()?;
    let versions_val = fetch_pack_versions(platform, project, prefer_mirror).await.ok()?;
    let list = versions_val.as_array()?;

    let current_pos = list
        .iter()
        .position(|v| v.get("id").and_then(|x| x.as_str()) == Some(current_id));

    for (idx, row) in list.iter().enumerate() {
        if let Some(pos) = current_pos {
            if idx >= pos {
                break;
            }
        }
        if row.get("type").and_then(|v| v.as_str()) != Some("release") {
            continue;
        }
        if row.get("downloadable").and_then(|v| v.as_bool()) != Some(true) {
            continue;
        }
        let loaders: Vec<&str> = row
            .get("loaders")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str()).collect())
            .unwrap_or_default();
        if !loaders.is_empty()
            && !current_loader.is_empty()
            && current_loader != "vanilla"
            && !loaders.iter().any(|l| l.eq_ignore_ascii_case(current_loader))
        {
            continue;
        }
        let ver_id = row.get("id").and_then(|v| v.as_str())?.to_string();
        if ver_id == current_id {
            return None;
        }
        let number = row
            .get("number")
            .and_then(|v| v.as_str())
            .unwrap_or(&ver_id)
            .to_string();
        return Some(PackUpdateHint {
            version_id: ver_id,
            number,
        });
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_entry(path: &str, content: &[u8], source: &str, pid: Option<&str>) -> ManagedFileEntry {
        ManagedFileEntry {
            path: path.into(),
            sha1: sha1_bytes_hex(content),
            size: content.len() as u64,
            source: source.into(),
            project_id: pid.map(String::from),
            file_id: None,
            required: source == "index",
        }
    }

    #[test]
    fn three_way_diff_preserves_unchanged_upstream_user_edits_and_disabled_mods() {
        let tmp = std::env::temp_dir().join(format!("pizza-diff-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(tmp.join("mods")).unwrap();
        fs::create_dir_all(tmp.join("config")).unwrap();
        fs::create_dir_all(tmp.join("saves/world1")).unwrap();

        // Write local files
        fs::write(tmp.join("config/unchanged.toml"), b"user_tweak=true").unwrap();
        fs::write(tmp.join("config/both_edited.toml"), b"user_val=2").unwrap();
        fs::write(tmp.join("mods/sodium-1.0.jar.disabled"), b"sodium_v1").unwrap();
        fs::write(tmp.join("mods/removed_mod.jar"), b"old_mod").unwrap();
        fs::write(tmp.join("mods/user_extra.jar"), b"my_mod").unwrap();
        fs::write(tmp.join("saves/world1/level.dat"), b"save_data").unwrap();
        fs::write(tmp.join("options.txt"), b"fov:90").unwrap();

        let old_mf = PackManifestFile {
            schema: 1,
            release_id: Some("v1".into()),
            files: vec![
                mk_entry("config/unchanged.toml", b"default=1", "override", None),
                mk_entry("config/both_edited.toml", b"default=1", "override", None),
                mk_entry("mods/sodium-1.0.jar", b"sodium_v1", "index", Some("sodium")),
                mk_entry("mods/removed_mod.jar", b"old_mod", "index", Some("old")),
            ],
        };

        let new_entries = vec![
            mk_entry("config/unchanged.toml", b"default=1", "override", None),
            mk_entry("config/both_edited.toml", b"author_v2=3", "override", None),
            mk_entry("mods/sodium-2.0.jar", b"sodium_v2", "index", Some("sodium")),
            mk_entry("mods/new_mod.jar", b"brand_new", "index", Some("newmod")),
        ];

        let diffs = compute_three_way_diff(&tmp, &old_mf, &new_entries);

        // 1. config/unchanged.toml -> NOT in diffs (user tweak silently preserved!)
        assert!(diffs.iter().all(|d| d.path != "config/unchanged.toml"));
        // 2. config/both_edited.toml -> Conflict
        assert!(diffs
            .iter()
            .any(|d| d.path == "config/both_edited.toml" && d.action == DiffAction::Conflict && !d.removes));
        // 3. mods/sodium-2.0.jar -> Add with preserve_disabled=true & old_disabled_path=mods/sodium-1.0.jar
        let sod = diffs.iter().find(|d| d.path == "mods/sodium-2.0.jar").unwrap();
        assert_eq!(sod.action, DiffAction::Add);
        assert!(sod.preserve_disabled);
        assert_eq!(sod.old_disabled_path.as_deref(), Some("mods/sodium-1.0.jar"));
        // 4. mods/removed_mod.jar -> Remove
        assert!(diffs
            .iter()
            .any(|d| d.path == "mods/removed_mod.jar" && d.action == DiffAction::Remove && d.removes));
        // 5. mods/user_extra.jar & saves/ & options.txt untouched
        assert!(diffs.iter().all(|d| d.path != "mods/user_extra.jar"));

        // Apply staging atomically (rejecting both_edited conflict -> keep user edit)
        let staging = tmp.join("_stage");
        fs::create_dir_all(staging.join("files/mods")).unwrap();
        fs::create_dir_all(staging.join("files/config")).unwrap();
        fs::write(staging.join("files/mods/sodium-2.0.jar"), b"sodium_v2").unwrap();
        fs::write(staging.join("files/mods/new_mod.jar"), b"brand_new").unwrap();
        fs::write(staging.join("files/config/both_edited.toml"), b"author_v2=3").unwrap();

        let new_mf = PackManifestFile {
            schema: 1,
            release_id: Some("v2".into()),
            files: new_entries,
        };
        apply_staged_diff_atomic(&tmp, &staging, &diffs, &HashSet::new(), &new_mf).unwrap();

        // Verify post-apply state
        assert_eq!(fs::read(tmp.join("config/unchanged.toml")).unwrap(), b"user_tweak=true");
        assert_eq!(fs::read(tmp.join("config/both_edited.toml")).unwrap(), b"user_val=2");
        assert!(!tmp.join("mods/sodium-1.0.jar.disabled").exists());
        assert!(tmp.join("mods/sodium-2.0.jar.disabled").is_file());
        assert!(!tmp.join("mods/sodium-2.0.jar").exists());
        assert!(!tmp.join("mods/removed_mod.jar").exists());
        assert!(tmp.join("mods/new_mod.jar").is_file());
        assert!(tmp.join("mods/user_extra.jar").is_file());
        assert_eq!(fs::read(tmp.join("saves/world1/level.dat")).unwrap(), b"save_data");
        assert_eq!(fs::read(tmp.join("options.txt")).unwrap(), b"fov:90");

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn backup_and_restore_roundtrip_swaps_cleanly() {
        let tmp = std::env::temp_dir().join(format!("pizza-bak-{}", uuid::Uuid::new_v4()));
        let data_root = tmp.join("data");
        let game_dir = tmp.join("game");
        fs::create_dir_all(game_dir.join("mods")).unwrap();
        fs::write(game_dir.join("mods/a.jar"), b"v1_bytes").unwrap();

        let bak = create_pack_backup(
            &data_root,
            "inst1",
            &game_dir,
            Some("1.0.0".into()),
            Some("rel1".into()),
            "1.21.1",
            "fabric",
            "0.16.0",
            "1.21.1-fabric",
        )
        .unwrap();

        // Simulate upgrade to v2
        fs::write(game_dir.join("mods/a.jar"), b"v2_bytes").unwrap();
        fs::write(game_dir.join("mods/b.jar"), b"v2_extra").unwrap();

        let swapped = restore_pack_backup(
            &data_root,
            "inst1",
            &game_dir,
            &bak,
            Some("2.0.0".into()),
            Some("rel2".into()),
            "1.21.1",
            "fabric",
            "0.16.5",
            "1.21.1-fabric",
        )
        .unwrap();

        assert_eq!(fs::read(game_dir.join("mods/a.jar")).unwrap(), b"v1_bytes");
        assert!(!game_dir.join("mods/b.jar").exists());
        assert_eq!(swapped.release.as_deref(), Some("2.0.0"));
        assert!(Path::new(&swapped.dir).is_dir());

        let _ = fs::remove_dir_all(&tmp);
    }
}
