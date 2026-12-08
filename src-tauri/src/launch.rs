use crate::accounts::AuthorizedSession;
use crate::servers::parse_server_address;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, BufWriter, Write};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const ABOVE_NORMAL_PRIORITY_CLASS: u32 = 0x0000_8000;
#[cfg(windows)]
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;

pub struct LaunchParams {
    pub instance_id: String,
    pub version_id: String,
    pub mc_root: PathBuf,
    pub game_dir: PathBuf,
    pub java_exe: PathBuf,
    pub memory_mib: u64,
    pub priority: String,
    pub fullscreen: bool,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub extra_jvm: String,
    pub extra_game: String,
    pub join_address: Option<String>,
    pub join_world: Option<String>,
    pub session: AuthorizedSession,
    pub log_file: PathBuf,
    pub launcher_version: String,
    pub on_lan_port: Option<Arc<dyn Fn(u16) + Send + Sync>>,
}

#[derive(Default)]
pub struct RunningGames {
    children: Mutex<HashMap<String, u32>>,
    lan_ports: Mutex<HashMap<String, u16>>,
}

impl RunningGames {
    pub fn insert(&self, instance_id: String, pid: u32) {
        if let Ok(mut map) = self.children.lock() {
            map.insert(instance_id, pid);
        }
    }

    pub fn remove(&self, instance_id: &str) {
        if let Ok(mut map) = self.children.lock() {
            map.remove(instance_id);
        }
        if let Ok(mut lan) = self.lan_ports.lock() {
            lan.remove(instance_id);
        }
    }

    pub fn set_lan_port(&self, instance_id: &str, port: u16) {
        if let Ok(mut lan) = self.lan_ports.lock() {
            lan.insert(instance_id.to_string(), port);
        }
    }

    pub fn lan_hosts(&self) -> Vec<(String, u16)> {
        self.lan_ports
            .lock()
            .map(|m| m.iter().map(|(k, &v)| (k.clone(), v)).collect())
            .unwrap_or_default()
    }

    pub fn is_running(&self, instance_id: &str) -> bool {
        self.children
            .lock()
            .map(|m| m.contains_key(instance_id))
            .unwrap_or(false)
    }

    pub fn stop(&self, instance_id: &str) -> Result<(), String> {
        let pid = self
            .children
            .lock()
            .ok()
            .and_then(|m| m.get(instance_id).copied())
            .ok_or("该实例当前未在运行")?;
        let mut cmd = Command::new("taskkill");
        cmd.args(["/PID", &pid.to_string(), "/T", "/F"]);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.status();
        Ok(())
    }
}

pub fn parse_lan_port_from_log_line(line: &str) -> Option<u16> {
    if let Some(start) = line.find("[AD]") {
        let rest = &line[start + 4..];
        if let Some(end) = rest.find("[/AD]") {
            if let Ok(port) = rest[..end].trim().parse::<u16>() {
                if port > 0 {
                    return Some(port);
                }
            }
        }
    }
    let markers = [
        "Local game hosted on port",
        "Started serving on",
        "本地游戏已在端口",
        "已在端口",
        "本地遊戲已在連接埠",
        "已在連接埠",
    ];
    for marker in markers {
        if let Some(idx) = line.find(marker) {
            let after = &line[idx + marker.len()..];
            let digits: String = after
                .chars()
                .skip_while(|c| !c.is_ascii_digit())
                .take_while(|c| c.is_ascii_digit())
                .collect();
            if let Ok(port) = digits.parse::<u16>() {
                if port > 0 {
                    return Some(port);
                }
            }
        }
    }
    None
}

pub fn append_fallback_join_args(game_args: &mut Vec<String>, join_address: Option<&str>) {
    let Some(addr) = join_address.map(str::trim).filter(|s| !s.is_empty()) else {
        return;
    };
    let already_has_join = game_args
        .iter()
        .any(|arg| arg == "--quickPlayMultiplayer" || arg == "--server");
    if already_has_join {
        return;
    }
    if let Ok((host, port, _)) = parse_server_address(addr) {
        game_args.push("--server".into());
        game_args.push(host);
        game_args.push("--port".into());
        game_args.push(port.to_string());
    }
}

/// Returns true if a Minecraft version string represents a non-release preview/snapshot build.
pub fn is_preview_version(version: &str) -> bool {
    let low = version.trim().to_ascii_lowercase();
    if low.is_empty() {
        return false;
    }
    if low.contains("-pre")
        || low.contains("-rc")
        || low.contains("snapshot")
        || low.contains("alpha")
        || low.contains("beta")
        || low.contains("experimental")
        || low.contains("combat")
        || low.contains("pre-release")
    {
        return true;
    }
    // Weekly snapshot format like "24w14a" or "25w02a"
    let bytes = low.as_bytes();
    bytes.len() >= 6
        && bytes[0].is_ascii_digit()
        && bytes[1].is_ascii_digit()
        && bytes[2] == b'w'
        && bytes[3].is_ascii_digit()
        && bytes[4].is_ascii_digit()
}

/// Resolve the effective game directory (`--gameDir`) given an instance's `mc_root`, `version_id`,
/// stored `directory`, and `isolation` toggle.
pub fn resolve_effective_game_dir(
    mc_root: &Path,
    version_id: &str,
    stored_dir: &Path,
    isolated: bool,
    is_pack: bool,
) -> PathBuf {
    if is_pack {
        return stored_dir.to_path_buf();
    }
    if !isolated {
        return mc_root.to_path_buf();
    }
    if stored_dir != mc_root && !stored_dir.as_os_str().is_empty() {
        return stored_dir.to_path_buf();
    }
    mc_root.join("versions").join(version_id)
}

pub fn required_java_major(mc_root: &Path, version_id: &str) -> Option<u32> {
    let chain = load_version_chain(mc_root, version_id).ok()?;
    chain
        .iter()
        .rev()
        .filter_map(|v| v.pointer("/javaVersion/majorVersion").and_then(|x| x.as_u64()))
        .find(|&m| m > 0)
        .map(|m| m as u32)
}

/// Prefer sibling `javaw.exe` over `java.exe` on Windows so no console window is ever created
/// and GPU drivers (NVIDIA Optimus / Intel) apply standard `javaw.exe` high-performance profiles.
pub fn resolve_launch_java_exe(java_exe: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(name) = java_exe.file_name().and_then(|n| n.to_str()) {
            if name.eq_ignore_ascii_case("java.exe") {
                let javaw = java_exe.with_file_name("javaw.exe");
                if javaw.is_file() {
                    return javaw;
                }
            }
        }
    }
    java_exe.to_path_buf()
}

fn load_version_chain(mc_root: &Path, version_id: &str) -> Result<Vec<Value>, String> {
    let mut chain = Vec::new();
    let mut cursor = Some(version_id.to_string());
    let mut seen = HashSet::new();
    for _ in 0..8 {
        let Some(id) = cursor else { break };
        if !seen.insert(id.clone()) {
            break;
        }
        let json_path = mc_root.join("versions").join(&id).join(format!("{id}.json"));
        let raw = fs::read_to_string(&json_path)
            .map_err(|_| format!("找不到版本配置文件：{}", json_path.display()))?;
        let val: Value =
            serde_json::from_str(&raw).map_err(|e| format!("版本 JSON 解析失败（{id}）：{e}"))?;
        cursor = val
            .get("inheritsFrom")
            .and_then(|v| v.as_str())
            .map(String::from);
        chain.push(val);
    }
    if chain.is_empty() {
        return Err("未能加载游戏版本配置".into());
    }
    // Reverse so base version comes first, child overrides last
    chain.reverse();
    Ok(chain)
}

fn rule_allows_windows(rules: Option<&Vec<Value>>, features: &HashMap<&str, bool>) -> bool {
    let Some(rules) = rules else {
        return true;
    };
    let mut allowed = false;
    for rule in rules {
        let action = rule
            .get("action")
            .and_then(|v| v.as_str())
            .unwrap_or("allow");
        let mut matched = true;
        if let Some(os) = rule.get("os") {
            if let Some(name) = os.get("name").and_then(|v| v.as_str()) {
                if name != "windows" {
                    matched = false;
                }
            }
            if let Some(arch) = os.get("arch").and_then(|v| v.as_str()) {
                if arch == "x86" {
                    matched = false;
                }
            }
        }
        if let Some(feats) = rule.get("features").and_then(|v| v.as_object()) {
            for (k, v) in feats {
                let want = v.as_bool().unwrap_or(false);
                let actual = features.get(k.as_str()).copied().unwrap_or(false);
                if want != actual {
                    matched = false;
                }
            }
        }
        if matched {
            allowed = action == "allow";
        }
    }
    allowed
}

pub fn rules_allow_windows_x64(item: &Value) -> bool {
    let features = HashMap::new();
    let rules = item.get("rules").and_then(|v| v.as_array());
    rule_allows_windows(rules, &features)
}

pub fn maven_to_path(name: &str) -> Option<String> {
    maven_to_rel_path(name, None)
}

fn maven_to_rel_path(name: &str, classifier: Option<&str>) -> Option<String> {
    let parts: Vec<&str> = name.split(':').collect();
    if parts.len() < 3 {
        return None;
    }
    let group = parts[0].replace('.', "/");
    let artifact = parts[1];
    let version = parts[2];
    let (ver, mut ext) = if let Some((v, e)) = version.split_once('@') {
        (v, e)
    } else {
        (version, "jar")
    };
    let extra_cls = if parts.len() >= 4 {
        let c = parts[3];
        if let Some((cc, e)) = c.split_once('@') {
            ext = e;
            Some(cc)
        } else {
            Some(c)
        }
    } else {
        classifier
    };
    let file = if let Some(cls) = extra_cls {
        format!("{artifact}-{ver}-{cls}.{ext}")
    } else {
        format!("{artifact}-{ver}.{ext}")
    };
    Some(format!("{group}/{artifact}/{ver}/{file}"))
}

fn extract_natives(jar_path: &Path, natives_dir: &Path, extracted_stamps: &mut HashSet<String>) {
    let stamp = jar_path
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.to_ascii_lowercase())
        .unwrap_or_default();
    if !stamp.is_empty() && extracted_stamps.contains(&stamp) {
        return;
    }
    let Ok(file) = File::open(jar_path) else {
        return;
    };
    let Ok(mut archive) = zip::ZipArchive::new(file) else {
        return;
    };
    let _ = fs::create_dir_all(natives_dir);
    for i in 0..archive.len() {
        let Ok(mut entry) = archive.by_index(i) else {
            continue;
        };
        let name = entry.name().to_string();
        if entry.is_dir() || name.starts_with("META-INF/") || !name.ends_with(".dll") {
            continue;
        }
        let Some(fname) = Path::new(&name).file_name() else {
            continue;
        };
        let dest = natives_dir.join(fname);
        if dest.exists() {
            continue;
        }
        if let Ok(mut out) = File::create(&dest) {
            let _ = io::copy(&mut entry, &mut out);
        }
    }
    if !stamp.is_empty() {
        extracted_stamps.insert(stamp);
    }
}

pub fn split_quoted_args(input: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if let Some(q) = quote {
            if c == q {
                quote = None;
            } else if c == '\\' && q == '"' {
                if let Some(next) = chars.next() {
                    cur.push(next);
                }
            } else {
                cur.push(c);
            }
        } else if c == '"' || c == '\'' {
            quote = Some(c);
        } else if c.is_whitespace() {
            if !cur.is_empty() {
                args.push(std::mem::take(&mut cur));
            }
        } else {
            cur.push(c);
        }
    }
    if !cur.is_empty() {
        args.push(cur);
    }
    args
}

fn substitute_vars(template: &str, vars: &HashMap<&str, String>) -> String {
    let mut out = template.to_string();
    for (k, v) in vars {
        let token = format!("${{{k}}}");
        if out.contains(&token) {
            out = out.replace(&token, v);
        }
    }
    out
}

fn collect_arg_list(
    node: Option<&Value>,
    features: &HashMap<&str, bool>,
    vars: &HashMap<&str, String>,
    out: &mut Vec<String>,
) {
    let Some(arr) = node.and_then(|v| v.as_array()) else {
        return;
    };
    for item in arr {
        if let Some(s) = item.as_str() {
            out.push(substitute_vars(s, vars));
        } else if let Some(obj) = item.as_object() {
            let rules = obj.get("rules").and_then(|v| v.as_array());
            if !rule_allows_windows(rules, features) {
                continue;
            }
            if let Some(val) = obj.get("value") {
                if let Some(s) = val.as_str() {
                    out.push(substitute_vars(s, vars));
                } else if let Some(list) = val.as_array() {
                    for s in list.iter().filter_map(|x| x.as_str()) {
                        out.push(substitute_vars(s, vars));
                    }
                }
            }
        }
    }
}

pub fn spawn_minecraft(params: LaunchParams) -> Result<Child, String> {
    if !params.java_exe.is_file() {
        return Err(format!("Java 不存在：{}", params.java_exe.display()));
    }
    let chain = load_version_chain(&params.mc_root, &params.version_id)?;
    let _ = fs::create_dir_all(&params.game_dir);

    let main_class = chain
        .iter()
        .rev()
        .filter_map(|v| v.get("mainClass").and_then(|x| x.as_str()))
        .find(|s| !s.is_empty())
        .ok_or("版本 JSON 缺少 mainClass")?
        .to_string();

    let asset_index = chain
        .iter()
        .rev()
        .filter_map(|v| {
            v.pointer("/assetIndex/id")
                .and_then(|x| x.as_str())
                .or_else(|| v.get("assets").and_then(|x| x.as_str()))
        })
        .find(|s| !s.is_empty())
        .unwrap_or("legacy")
        .to_string();

    let version_type = chain
        .iter()
        .rev()
        .filter_map(|v| v.get("type").and_then(|x| x.as_str()))
        .next()
        .unwrap_or("release")
        .to_string();

    let natives_dir = params
        .mc_root
        .join("versions")
        .join(&params.version_id)
        .join("natives");
    let libraries_dir = params.mc_root.join("libraries");
    let empty_features: HashMap<&str, bool> = HashMap::new();

    // Load previously extracted native JAR stamps so repeat launches skip reopening native ZIPs
    let natives_stamp_path = natives_dir.join(".pizza-natives.stamp");
    let mut extracted_stamps: HashSet<String> = fs::read_to_string(&natives_stamp_path)
        .map(|s| s.lines().map(|l| l.trim().to_ascii_lowercase()).filter(|l| !l.is_empty()).collect())
        .unwrap_or_default();
    let initial_stamp_count = extracted_stamps.len();

    // Build classpath preserving child-first override by artifact group:name
    let mut cp_entries: Vec<PathBuf> = Vec::new();
    let mut seen_cp: HashSet<String> = HashSet::new();
    for part in chain.iter().rev() {
        let Some(libs) = part.get("libraries").and_then(|v| v.as_array()) else {
            continue;
        };
        for lib in libs {
            let rules = lib.get("rules").and_then(|v| v.as_array());
            if !rule_allows_windows(rules, &empty_features) {
                continue;
            }
            // Extract Windows natives if present
            if let Some(native_key) = lib.pointer("/natives/windows").and_then(|v| v.as_str()) {
                let resolved_key = native_key.replace("${arch}", "64");
                if let Some(rel) = lib
                    .pointer(&format!("/downloads/classifiers/{resolved_key}/path"))
                    .and_then(|v| v.as_str())
                    .map(String::from)
                    .or_else(|| {
                        lib.get("name")
                            .and_then(|v| v.as_str())
                            .and_then(|n| maven_to_rel_path(n, Some(&resolved_key)))
                    })
                {
                    let native_jar = libraries_dir.join(rel.replace('/', "\\"));
                    if native_jar.is_file() {
                        extract_natives(&native_jar, &natives_dir, &mut extracted_stamps);
                    }
                }
            }
            // Regular classpath library jar
            let rel = lib
                .pointer("/downloads/artifact/path")
                .and_then(|v| v.as_str())
                .map(String::from)
                .or_else(|| {
                    lib.get("name")
                        .and_then(|v| v.as_str())
                        .and_then(|n| maven_to_rel_path(n, None))
                });
            if let Some(rel) = rel {
                let jar = libraries_dir.join(rel.replace('/', "\\"));
                if jar.is_file() {
                    let key = jar.to_string_lossy().to_ascii_lowercase();
                    if seen_cp.insert(key) {
                        cp_entries.push(jar);
                    }
                }
            }
        }
    }

    if extracted_stamps.len() > initial_stamp_count {
        let mut lines: Vec<&str> = extracted_stamps.iter().map(String::as_str).collect();
        lines.sort_unstable();
        let _ = fs::write(&natives_stamp_path, lines.join("\n"));
    }

    // Add client JAR (check child version jar first, then inherited jar)
    let client_jar = chain
        .iter()
        .rev()
        .filter_map(|v| v.get("jar").or_else(|| v.get("id")).and_then(|x| x.as_str()))
        .map(|id| params.mc_root.join("versions").join(id).join(format!("{id}.jar")))
        .find(|p| p.is_file())
        .ok_or_else(|| format!("找不到游戏主程序 JAR（{}）", params.version_id))?;
    cp_entries.push(client_jar);

    let classpath = cp_entries
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect::<Vec<_>>()
        .join(";");

    let mut features: HashMap<&str, bool> = HashMap::new();
    features.insert("has_custom_resolution", params.width.is_some() && params.height.is_some());
    features.insert("has_quick_plays_support", params.join_world.is_some() || params.join_address.is_some());
    features.insert("is_quick_play_singleplayer", params.join_world.is_some());
    features.insert("is_quick_play_multiplayer", params.join_address.is_some());

    let mut vars: HashMap<&str, String> = HashMap::new();
    vars.insert("auth_player_name", params.session.name.clone());
    vars.insert("version_name", params.version_id.clone());
    vars.insert("game_directory", params.game_dir.to_string_lossy().to_string());
    vars.insert("assets_root", params.mc_root.join("assets").to_string_lossy().to_string());
    vars.insert("assets_index_name", asset_index);
    vars.insert("auth_uuid", params.session.uuid.clone());
    vars.insert("auth_access_token", params.session.token.clone());
    vars.insert("clientid", params.session.client_id.clone());
    vars.insert("auth_xuid", params.session.xuid.clone());
    vars.insert(
        "user_type",
        if params.session.account_type == "microsoft" { "msa" } else { "legacy" }.into(),
    );
    vars.insert("version_type", version_type);
    vars.insert("user_properties", "{}".into());
    vars.insert("natives_directory", natives_dir.to_string_lossy().to_string());
    vars.insert("library_directory", libraries_dir.to_string_lossy().to_string());
    vars.insert("classpath_separator", ";".into());
    vars.insert("launcher_name", "PIZZA".into());
    vars.insert("launcher_version", params.launcher_version);
    vars.insert("classpath", classpath.clone());
    if let (Some(w), Some(h)) = (params.width, params.height) {
        vars.insert("resolution_width", w.to_string());
        vars.insert("resolution_height", h.to_string());
    }
    if let Some(ref world) = params.join_world {
        vars.insert("quickPlaySingleplayer", world.clone());
    }
    if let Some(ref addr) = params.join_address {
        vars.insert("quickPlayMultiplayer", addr.clone());
    }

    let extra_jvm_parsed = split_quoted_args(&params.extra_jvm);
    let user_sets_xms = extra_jvm_parsed.iter().any(|a| a.starts_with("-Xms"));
    let user_sets_gc = extra_jvm_parsed.iter().any(|a| {
        matches!(
            a.as_str(),
            "-XX:+UseZGC"
                | "-XX:+UseShenandoahGC"
                | "-XX:+UseParallelGC"
                | "-XX:+UseSerialGC"
                | "-XX:+UseG1GC"
        )
    });

    let max_mib = params.memory_mib.max(512);
    let init_mib = (max_mib / 4).clamp(512, 1024).min(max_mib);

    let mut jvm_args: Vec<String> = Vec::with_capacity(16);
    if !user_sets_xms {
        jvm_args.push(format!("-Xms{init_mib}M"));
    }
    jvm_args.push(format!("-Xmx{max_mib}M"));
    if !user_sets_gc {
        jvm_args.extend([
            "-XX:+UnlockExperimentalVMOptions".into(),
            "-XX:+UseG1GC".into(),
            "-XX:G1NewSizePercent=20".into(),
            "-XX:G1ReservePercent=20".into(),
            "-XX:MaxGCPauseMillis=50".into(),
            "-XX:G1HeapRegionSize=32M".into(),
        ]);
    }
    jvm_args.extend([
        "-XX:-UseAdaptiveSizePolicy".into(),
        "-XX:-OmitStackTraceInFastThrow".into(),
        "-Dfml.ignoreInvalidMinecraftCertificates=true".into(),
        "-Dfml.ignorePatchDiscrepancies=true".into(),
    ]);

    let has_modern_jvm = chain.iter().any(|p| p.pointer("/arguments/jvm").is_some());
    if has_modern_jvm {
        for part in &chain {
            collect_arg_list(part.pointer("/arguments/jvm"), &features, &vars, &mut jvm_args);
        }
    } else {
        jvm_args.push(format!("-Djava.library.path={}", natives_dir.display()));
        jvm_args.push("-cp".into());
        jvm_args.push(classpath);
    }
    jvm_args.extend(extra_jvm_parsed);

    let mut game_args: Vec<String> = Vec::new();
    let has_modern_game = chain.iter().any(|p| p.pointer("/arguments/game").is_some());
    if has_modern_game {
        for part in &chain {
            collect_arg_list(part.pointer("/arguments/game"), &features, &vars, &mut game_args);
        }
    } else if let Some(legacy) = chain
        .iter()
        .rev()
        .filter_map(|p| p.get("minecraftArguments").and_then(|v| v.as_str()))
        .next()
    {
        for tok in split_quoted_args(legacy) {
            game_args.push(substitute_vars(&tok, &vars));
        }
    }

    // Covers both legacy (<1.13) and modern pre-QuickPlay (1.13–1.19.4) versions
    append_fallback_join_args(&mut game_args, params.join_address.as_deref());

    if params.fullscreen && !game_args.iter().any(|a| a == "--fullscreen") {
        game_args.push("--fullscreen".into());
    }
    game_args.extend(split_quoted_args(&params.extra_game));

    if let Some(parent) = params.log_file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let log_file = File::create(&params.log_file).map_err(|e| format!("无法创建游戏日志：{e}"))?;
    let log_out = Arc::new(Mutex::new(BufWriter::with_capacity(64 * 1024, log_file)));

    let launch_exe = resolve_launch_java_exe(&params.java_exe);
    let mut cmd = Command::new(&launch_exe);
    cmd.current_dir(&params.game_dir)
        .args(&jvm_args)
        .arg(&main_class)
        .args(&game_args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    {
        let prio_flag = match params.priority.as_str() {
            "high" | "above_normal" | "above-normal" => ABOVE_NORMAL_PRIORITY_CLASS,
            "low" | "below_normal" | "below-normal" => BELOW_NORMAL_PRIORITY_CLASS,
            _ => 0,
        };
        cmd.creation_flags(CREATE_NO_WINDOW | prio_flag);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动游戏进程失败（{}）：{e}", params.instance_id))?;

    let spawn_pipe_reader = |stream: Box<dyn io::Read + Send>,
                             log_writer: Arc<Mutex<BufWriter<File>>>,
                             on_lan: Option<Arc<dyn Fn(u16) + Send + Sync>>| {
        std::thread::spawn(move || {
            let mut reader = BufReader::with_capacity(32 * 1024, stream);
            let mut buf = Vec::with_capacity(512);
            let mut last_flush = Instant::now();
            while let Ok(n) = reader.read_until(b'\n', &mut buf) {
                if n == 0 {
                    break;
                }
                if let Ok(mut f) = log_writer.lock() {
                    let _ = f.write_all(&buf);
                    if last_flush.elapsed() >= Duration::from_millis(500) {
                        let _ = f.flush();
                        last_flush = Instant::now();
                    }
                }
                if let Some(ref cb) = on_lan {
                    let line = String::from_utf8_lossy(&buf);
                    if let Some(port) = parse_lan_port_from_log_line(&line) {
                        cb(port);
                    }
                }
                buf.clear();
            }
            if let Ok(mut f) = log_writer.lock() {
                let _ = f.flush();
            }
        });
    };

    if let Some(stdout) = child.stdout.take() {
        spawn_pipe_reader(Box::new(stdout), Arc::clone(&log_out), params.on_lan_port.clone());
    }
    if let Some(stderr) = child.stderr.take() {
        spawn_pipe_reader(Box::new(stderr), Arc::clone(&log_out), params.on_lan_port.clone());
    }

    Ok(child)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_quoted_jvm_arguments() {
        let parsed = split_quoted_args(r#"-Xmx4G "-Dfoo=bar baz" -XX:+UseG1GC"#);
        assert_eq!(parsed, vec!["-Xmx4G", "-Dfoo=bar baz", "-XX:+UseG1GC"]);
    }

    #[test]
    fn maps_maven_coordinates_to_paths() {
        assert_eq!(
            maven_to_rel_path("net.fabricmc:fabric-loader:0.16.10", None).unwrap(),
            "net/fabricmc/fabric-loader/0.16.10/fabric-loader-0.16.10.jar"
        );
    }

    #[test]
    fn appends_fallback_server_args_for_pre_quickplay_versions() {
        let mut modern_119 = vec!["--username".into(), "Steve".into()];
        append_fallback_join_args(&mut modern_119, Some("play.example.com:25566"));
        assert_eq!(
            modern_119,
            vec!["--username", "Steve", "--server", "play.example.com", "--port", "25566"]
        );

        let mut modern_121 = vec!["--quickPlayMultiplayer".into(), "play.example.com".into()];
        append_fallback_join_args(&mut modern_121, Some("play.example.com:25566"));
        assert_eq!(modern_121.len(), 2);
    }

    #[test]
    fn parses_lan_port_from_en_zh_and_multicast_lines() {
        assert_eq!(
            parse_lan_port_from_log_line("[16:40:01] [Render thread/INFO]: Local game hosted on port 51234"),
            Some(51234)
        );
        assert_eq!(
            parse_lan_port_from_log_line("[16:40:01] [Render thread/INFO]: 本地游戏已在端口 54321 上开启"),
            Some(54321)
        );
        assert_eq!(
            parse_lan_port_from_log_line("[MOTD]Steve - New World[/MOTD][AD]45678[/AD]"),
            Some(45678)
        );
        assert_eq!(parse_lan_port_from_log_line("Normal log line"), None);
    }

    #[test]
    fn prefers_sibling_javaw_when_available() {
        let tmp = std::env::temp_dir().join(format!("pizza-javaw-test-{}", std::process::id()));
        let _ = fs::create_dir_all(&tmp);
        let java = tmp.join("java.exe");
        let javaw = tmp.join("javaw.exe");
        fs::write(&java, b"").unwrap();
        assert_eq!(resolve_launch_java_exe(&java), java);
        fs::write(&javaw, b"").unwrap();
        #[cfg(windows)]
        assert_eq!(resolve_launch_java_exe(&java), javaw);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn detects_preview_versions_and_resolves_isolation_dirs() {
        assert!(!is_preview_version("1.21.4"));
        assert!(!is_preview_version("26.1.2"));
        assert!(is_preview_version("24w14a"));
        assert!(is_preview_version("1.21.5-pre2"));
        assert!(is_preview_version("1.21.5-rc1"));
        assert!(is_preview_version("25w10a"));

        let root = Path::new(r"D:\mc\.minecraft");
        let ver_dir = root.join("versions").join("1.21.4");
        assert_eq!(resolve_effective_game_dir(root, "1.21.4", &ver_dir, false, false), root);
        assert_eq!(resolve_effective_game_dir(root, "1.21.4", root, true, false), ver_dir);
    }
}
