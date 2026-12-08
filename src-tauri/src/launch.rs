use crate::accounts::AuthorizedSession;
use crate::servers::parse_server_address;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};

pub struct LaunchParams {
    pub instance_id: String,
    pub version_id: String,
    pub mc_root: PathBuf,
    pub game_dir: PathBuf,
    pub java_exe: PathBuf,
    pub memory_mib: u64,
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
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .status();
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

fn extract_natives(jar_path: &Path, natives_dir: &Path) {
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
                        extract_natives(&native_jar, &natives_dir);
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

    let mut jvm_args: Vec<String> = vec![
        format!("-Xmx{}M", params.memory_mib.max(512)),
        "-XX:+UseG1GC".into(),
        "-XX:-UseAdaptiveSizePolicy".into(),
        "-XX:-OmitStackTraceInFastThrow".into(),
        "-Dfml.ignoreInvalidMinecraftCertificates=true".into(),
        "-Dfml.ignorePatchDiscrepancies=true".into(),
    ];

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
    jvm_args.extend(split_quoted_args(&params.extra_jvm));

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
    let log_out = Arc::new(Mutex::new(
        File::create(&params.log_file).map_err(|e| format!("无法创建游戏日志：{e}"))?,
    ));

    let mut cmd = Command::new(&params.java_exe);
    cmd.current_dir(&params.game_dir)
        .args(&jvm_args)
        .arg(&main_class)
        .args(&game_args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动游戏进程失败（{}）：{e}", params.instance_id))?;

    if let Some(stdout) = child.stdout.take() {
        let log_writer = Arc::clone(&log_out);
        let on_lan = params.on_lan_port.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut buf = Vec::new();
            while let Ok(n) = reader.read_until(b'\n', &mut buf) {
                if n == 0 {
                    break;
                }
                if let Ok(mut f) = log_writer.lock() {
                    let _ = f.write_all(&buf);
                }
                if let Some(ref cb) = on_lan {
                    let line = String::from_utf8_lossy(&buf);
                    if let Some(port) = parse_lan_port_from_log_line(&line) {
                        cb(port);
                    }
                }
                buf.clear();
            }
        });
    }
    if let Some(stderr) = child.stderr.take() {
        let log_writer = Arc::clone(&log_out);
        let on_lan = params.on_lan_port.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stderr);
            let mut buf = Vec::new();
            while let Ok(n) = reader.read_until(b'\n', &mut buf) {
                if n == 0 {
                    break;
                }
                if let Ok(mut f) = log_writer.lock() {
                    let _ = f.write_all(&buf);
                }
                if let Some(ref cb) = on_lan {
                    let line = String::from_utf8_lossy(&buf);
                    if let Some(port) = parse_lan_port_from_log_line(&line) {
                        cb(port);
                    }
                }
                buf.clear();
            }
        });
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
}
