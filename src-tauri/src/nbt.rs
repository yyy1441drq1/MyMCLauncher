use crate::download::atomic_rename;
use crate::servers::parse_server_address;
use base64::Engine;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};

const FILE_LIMIT: usize = 8 * 1024 * 1024;
const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

#[derive(Debug, Clone, PartialEq)]
pub enum NbtTag {
    Byte(i8),
    Short(i16),
    Int(i32),
    Long(i64),
    Float(f32),
    Double(f64),
    ByteArray(Vec<i8>),
    String(String),
    List(u8, Vec<NbtTag>),
    Compound(Vec<(String, NbtTag)>),
    IntArray(Vec<i32>),
    LongArray(Vec<i64>),
}

impl NbtTag {
    fn tag_id(&self) -> u8 {
        match self {
            NbtTag::Byte(_) => 1,
            NbtTag::Short(_) => 2,
            NbtTag::Int(_) => 3,
            NbtTag::Long(_) => 4,
            NbtTag::Float(_) => 5,
            NbtTag::Double(_) => 6,
            NbtTag::ByteArray(_) => 7,
            NbtTag::String(_) => 8,
            NbtTag::List(_, _) => 9,
            NbtTag::Compound(_) => 10,
            NbtTag::IntArray(_) => 11,
            NbtTag::LongArray(_) => 12,
        }
    }
}

fn read_u8(cur: &mut Cursor<&[u8]>) -> Result<u8, String> {
    let mut b = [0u8; 1];
    cur.read_exact(&mut b).map_err(|_| "NBT 数据意外结束".to_string())?;
    Ok(b[0])
}
fn read_i16(cur: &mut Cursor<&[u8]>) -> Result<i16, String> {
    let mut b = [0u8; 2];
    cur.read_exact(&mut b).map_err(|_| "NBT 数据意外结束".to_string())?;
    Ok(i16::from_be_bytes(b))
}
fn read_u16(cur: &mut Cursor<&[u8]>) -> Result<u16, String> {
    let mut b = [0u8; 2];
    cur.read_exact(&mut b).map_err(|_| "NBT 数据意外结束".to_string())?;
    Ok(u16::from_be_bytes(b))
}
fn read_i32(cur: &mut Cursor<&[u8]>) -> Result<i32, String> {
    let mut b = [0u8; 4];
    cur.read_exact(&mut b).map_err(|_| "NBT 数据意外结束".to_string())?;
    Ok(i32::from_be_bytes(b))
}
fn read_i64(cur: &mut Cursor<&[u8]>) -> Result<i64, String> {
    let mut b = [0u8; 8];
    cur.read_exact(&mut b).map_err(|_| "NBT 数据意外结束".to_string())?;
    Ok(i64::from_be_bytes(b))
}
fn read_string(cur: &mut Cursor<&[u8]>) -> Result<String, String> {
    let len = read_u16(cur)? as usize;
    let mut buf = vec![0u8; len];
    cur.read_exact(&mut buf).map_err(|_| "NBT 字符串截断".to_string())?;
    Ok(String::from_utf8_lossy(&buf).to_string())
}

fn read_payload(cur: &mut Cursor<&[u8]>, tag_id: u8, depth: usize) -> Result<NbtTag, String> {
    if depth > 64 {
        return Err("NBT 嵌套过深".into());
    }
    match tag_id {
        1 => Ok(NbtTag::Byte(read_u8(cur)? as i8)),
        2 => Ok(NbtTag::Short(read_i16(cur)?)),
        3 => Ok(NbtTag::Int(read_i32(cur)?)),
        4 => Ok(NbtTag::Long(read_i64(cur)?)),
        5 => Ok(NbtTag::Float(f32::from_bits(read_i32(cur)? as u32))),
        6 => Ok(NbtTag::Double(f64::from_bits(read_i64(cur)? as u64))),
        7 => {
            let n = read_i32(cur)?.max(0) as usize;
            let mut out = Vec::with_capacity(n.min(65536));
            for _ in 0..n {
                out.push(read_u8(cur)? as i8);
            }
            Ok(NbtTag::ByteArray(out))
        }
        8 => Ok(NbtTag::String(read_string(cur)?)),
        9 => {
            let elem_id = read_u8(cur)?;
            let n = read_i32(cur)?.max(0) as usize;
            let mut out = Vec::with_capacity(n.min(4096));
            for _ in 0..n {
                out.push(read_payload(cur, elem_id, depth + 1)?);
            }
            Ok(NbtTag::List(elem_id, out))
        }
        10 => {
            let mut entries = Vec::new();
            loop {
                let id = read_u8(cur)?;
                if id == 0 {
                    break;
                }
                let name = read_string(cur)?;
                let val = read_payload(cur, id, depth + 1)?;
                entries.push((name, val));
            }
            Ok(NbtTag::Compound(entries))
        }
        11 => {
            let n = read_i32(cur)?.max(0) as usize;
            let mut out = Vec::with_capacity(n.min(65536));
            for _ in 0..n {
                out.push(read_i32(cur)?);
            }
            Ok(NbtTag::IntArray(out))
        }
        12 => {
            let n = read_i32(cur)?.max(0) as usize;
            let mut out = Vec::with_capacity(n.min(65536));
            for _ in 0..n {
                out.push(read_i64(cur)?);
            }
            Ok(NbtTag::LongArray(out))
        }
        _ => Err(format!("未知 NBT 标签类型: {tag_id}")),
    }
}

pub fn parse_nbt_root(bytes: &[u8]) -> Result<(String, NbtTag), String> {
    let mut cur = Cursor::new(bytes);
    let root_id = read_u8(&mut cur)?;
    if root_id != 10 {
        return Err("NBT 根节点不是 Compound".into());
    }
    let root_name = read_string(&mut cur)?;
    let root_val = read_payload(&mut cur, 10, 0)?;
    Ok((root_name, root_val))
}

fn write_string(out: &mut Vec<u8>, s: &str) {
    let b = s.as_bytes();
    let len = b.len().min(u16::MAX as usize) as u16;
    out.extend_from_slice(&len.to_be_bytes());
    out.extend_from_slice(&b[..len as usize]);
}

fn write_payload(out: &mut Vec<u8>, tag: &NbtTag) {
    match tag {
        NbtTag::Byte(v) => out.push(*v as u8),
        NbtTag::Short(v) => out.extend_from_slice(&v.to_be_bytes()),
        NbtTag::Int(v) => out.extend_from_slice(&v.to_be_bytes()),
        NbtTag::Long(v) => out.extend_from_slice(&v.to_be_bytes()),
        NbtTag::Float(v) => out.extend_from_slice(&v.to_bits().to_be_bytes()),
        NbtTag::Double(v) => out.extend_from_slice(&v.to_bits().to_be_bytes()),
        NbtTag::ByteArray(arr) => {
            out.extend_from_slice(&(arr.len() as i32).to_be_bytes());
            for v in arr {
                out.push(*v as u8);
            }
        }
        NbtTag::String(s) => write_string(out, s),
        NbtTag::List(elem_id, items) => {
            let actual_id = if items.is_empty() { *elem_id } else { items[0].tag_id() };
            out.push(actual_id);
            out.extend_from_slice(&(items.len() as i32).to_be_bytes());
            for item in items {
                write_payload(out, item);
            }
        }
        NbtTag::Compound(entries) => {
            for (k, v) in entries {
                out.push(v.tag_id());
                write_string(out, k);
                write_payload(out, v);
            }
            out.push(0); // TAG_End
        }
        NbtTag::IntArray(arr) => {
            out.extend_from_slice(&(arr.len() as i32).to_be_bytes());
            for v in arr {
                out.extend_from_slice(&v.to_be_bytes());
            }
        }
        NbtTag::LongArray(arr) => {
            out.extend_from_slice(&(arr.len() as i32).to_be_bytes());
            for v in arr {
                out.extend_from_slice(&v.to_be_bytes());
            }
        }
    }
}

pub fn encode_nbt_root(root_name: &str, root: &NbtTag) -> Vec<u8> {
    let mut out = Vec::new();
    out.push(root.tag_id());
    write_string(&mut out, root_name);
    write_payload(&mut out, root);
    out
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerEntryView {
    pub index: usize,
    pub name: String,
    pub address: String,
    pub icon: String,
    pub resources: String, // "ask" | "always" | "never"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServersListView {
    pub revision: String,
    pub servers: Vec<ServerEntryView>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerChangeRequest {
    pub revision: String,
    pub action: String, // add | edit | remove | move
    pub index: Option<usize>,
    pub direction: Option<i32>,
    pub name: Option<String>,
    pub address: Option<String>,
    pub icon: Option<String>,
    pub resources: Option<String>,
}

fn validate_icon(raw: Option<&str>) -> String {
    let Some(s) = raw else { return String::new() };
    if s.len() > 65536 {
        return String::new();
    }
    let payload = s.strip_prefix("data:image/png;base64,").unwrap_or(s);
    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(payload) else {
        return String::new();
    };
    if bytes.len() < 24 || &bytes[..8] != PNG_MAGIC {
        return String::new();
    }
    let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    if w != 64 || h != 64 {
        return String::new();
    }
    format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&bytes)
    )
}

struct LoadedServersFile {
    path: PathBuf,
    revision: String,
    compressed: bool,
    root_name: String,
    root: NbtTag,
}

fn load_servers_file(directory: &Path) -> Result<LoadedServersFile, String> {
    let path = directory.join("servers.dat");
    if !path.exists() {
        return Ok(LoadedServersFile {
            path,
            revision: "missing".into(),
            compressed: false,
            root_name: String::new(),
            root: NbtTag::Compound(vec![("servers".into(), NbtTag::List(10, Vec::new()))]),
        });
    }
    let bytes = fs::read(&path).map_err(|e| format!("读取 servers.dat 失败: {e}"))?;
    if bytes.len() > FILE_LIMIT {
        return Err("servers.dat 超过大小限制".into());
    }
    let revision = hex::encode(Sha256::digest(&bytes));
    let compressed = bytes.len() >= 2 && bytes[0] == 0x1f && bytes[1] == 0x8b;
    let raw = if compressed {
        let dec = GzDecoder::new(&bytes[..]);
        let mut buf = Vec::new();
        dec.take(FILE_LIMIT as u64)
            .read_to_end(&mut buf)
            .map_err(|e| format!("解压 servers.dat 失败: {e}"))?;
        buf
    } else {
        bytes
    };
    let (root_name, root) = parse_nbt_root(&raw)?;
    Ok(LoadedServersFile {
        path,
        revision,
        compressed,
        root_name,
        root,
    })
}

fn compound_get<'a>(entries: &'a [(String, NbtTag)], key: &str) -> Option<&'a NbtTag> {
    entries.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

fn compound_set(entries: &mut Vec<(String, NbtTag)>, key: &str, val: NbtTag) {
    if let Some(pos) = entries.iter().position(|(k, _)| k == key) {
        entries[pos].1 = val;
    } else {
        entries.push((key.to_string(), val));
    }
}

fn compound_remove(entries: &mut Vec<(String, NbtTag)>, key: &str) {
    entries.retain(|(k, _)| k != key);
}

fn build_view(loaded: &LoadedServersFile) -> Result<ServersListView, String> {
    let NbtTag::Compound(ref top) = loaded.root else {
        return Err("无法识别 servers.dat 结构".into());
    };
    let mut servers = Vec::new();
    if let Some(NbtTag::List(_, list)) = compound_get(top, "servers") {
        for (idx, item) in list.iter().enumerate() {
            if let NbtTag::Compound(fields) = item {
                let name = match compound_get(fields, "name") {
                    Some(NbtTag::String(s)) => s.clone(),
                    _ => String::new(),
                };
                let address = match compound_get(fields, "ip") {
                    Some(NbtTag::String(s)) => s.clone(),
                    _ => String::new(),
                };
                let icon = match compound_get(fields, "icon") {
                    Some(NbtTag::String(s)) => validate_icon(Some(s)),
                    _ => String::new(),
                };
                let resources = match compound_get(fields, "acceptTextures") {
                    Some(NbtTag::Byte(b)) => {
                        if *b != 0 {
                            "always".into()
                        } else {
                            "never".into()
                        }
                    }
                    _ => "ask".into(),
                };
                servers.push(ServerEntryView {
                    index: idx,
                    name,
                    address,
                    icon,
                    resources,
                });
            }
        }
    }
    Ok(ServersListView {
        revision: loaded.revision.clone(),
        servers,
    })
}

pub fn read_servers(directory: &Path) -> Result<ServersListView, String> {
    let loaded = load_servers_file(directory)?;
    build_view(&loaded)
}

pub fn change_servers(directory: &Path, req: &ServerChangeRequest) -> Result<ServersListView, String> {
    let mut loaded = load_servers_file(directory)?;
    if req.revision != loaded.revision {
        return Err("游戏服务器列表已更新，请刷新后重试".into());
    }

    let NbtTag::Compound(ref mut top) = loaded.root else {
        return Err("servers.dat 根节点无效".into());
    };
    if !top.iter().any(|(k, _)| k == "servers") {
        top.push(("servers".into(), NbtTag::List(10, Vec::new())));
    }
    let Some((_, NbtTag::List(elem_id, rows))) = top.iter_mut().find(|(k, _)| k == "servers")
    else {
        return Err("servers.dat 列表格式无效".into());
    };
    *elem_id = 10;

    match req.action.as_str() {
        "add" | "edit" => {
            let raw_addr = req.address.as_deref().unwrap_or("").trim();
            if raw_addr.is_empty() || raw_addr.len() > 300 {
                return Err("请输入有效的服务器地址".into());
            }
            let (_host, _port, target_addr) = parse_server_address(raw_addr)?;
            let raw_name = req.name.as_deref().unwrap_or("").trim();
            let label: String = if raw_name.is_empty() {
                target_addr.chars().take(60).collect()
            } else {
                raw_name.to_string()
            };
            if label.is_empty() || label.chars().count() > 60 {
                return Err("请输入 1–60 字的服务器名称".into());
            }
            let res_opt = req.resources.as_deref().unwrap_or("ask");
            if !matches!(res_opt, "ask" | "always" | "never") {
                return Err("服务器资源包选项无效".into());
            }

            let valid_icon = validate_icon(req.icon.as_deref());
            let mut fields = if req.action == "edit" {
                let idx = req.index.ok_or("缺少服务器索引")?;
                if idx >= rows.len() {
                    return Err("服务器条目已变化".into());
                }
                match &rows[idx] {
                    NbtTag::Compound(f) => f.clone(),
                    _ => Vec::new(),
                }
            } else {
                Vec::new()
            };

            compound_set(&mut fields, "name", NbtTag::String(label));
            compound_set(&mut fields, "ip", NbtTag::String(target_addr));
            if !valid_icon.is_empty()
                && (req.action == "add" || compound_get(&fields, "icon").is_none())
            {
                let stripped = valid_icon
                    .strip_prefix("data:image/png;base64,")
                    .unwrap_or(&valid_icon);
                compound_set(&mut fields, "icon", NbtTag::String(stripped.to_string()));
            }
            if res_opt == "ask" {
                compound_remove(&mut fields, "acceptTextures");
            } else {
                compound_set(
                    &mut fields,
                    "acceptTextures",
                    NbtTag::Byte(if res_opt == "always" { 1 } else { 0 }),
                );
            }

            if req.action == "add" {
                rows.push(NbtTag::Compound(fields));
            } else if let Some(idx) = req.index {
                rows[idx] = NbtTag::Compound(fields);
            }
        }
        "remove" => {
            let idx = req.index.ok_or("缺少服务器索引")?;
            if idx >= rows.len() {
                return Err("服务器条目已变化".into());
            }
            rows.remove(idx);
        }
        "move" => {
            let idx = req.index.ok_or("缺少服务器索引")?;
            let dir = req.direction.ok_or("缺少移动方向")?;
            if dir != 1 && dir != -1 {
                return Err("无法移动到该位置".into());
            }
            let next = idx as isize + dir as isize;
            if next < 0 || next as usize >= rows.len() {
                return Err("无法移动到该位置".into());
            }
            rows.swap(idx, next as usize);
        }
        _ => return Err("未知的服务器操作".into()),
    }

    let raw = encode_nbt_root(&loaded.root_name, &loaded.root);
    if raw.len() > FILE_LIMIT {
        return Err("服务器列表超过大小限制".into());
    }
    let output_bytes = if loaded.compressed {
        let mut enc = GzEncoder::new(Vec::new(), Compression::default());
        enc.write_all(&raw).map_err(|e| e.to_string())?;
        enc.finish().map_err(|e| e.to_string())?
    } else {
        raw
    };

    fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    let tmp = directory.join(format!("servers.dat.{}.tmp", uuid::Uuid::new_v4().simple()));
    fs::write(&tmp, &output_bytes).map_err(|e| format!("写入 servers.dat 失败: {e}"))?;
    atomic_rename(&tmp, &loaded.path)?;

    loaded.revision = hex::encode(Sha256::digest(&output_bytes));
    build_view(&loaded)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_servers_dat_and_rejects_stale_revision() {
        let tmp = std::env::temp_dir().join(format!("pizza-nbt-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();

        let initial = read_servers(&tmp).unwrap();
        assert_eq!(initial.revision, "missing");
        assert!(initial.servers.is_empty());

        let added = change_servers(
            &tmp,
            &ServerChangeRequest {
                revision: initial.revision.clone(),
                action: "add".into(),
                index: None,
                direction: None,
                name: Some("Hypixel".into()),
                address: Some("mc.hypixel.net".into()),
                icon: None,
                resources: Some("always".into()),
            },
        )
        .unwrap();
        assert_eq!(added.servers.len(), 1);
        assert_eq!(added.servers[0].name, "Hypixel");
        assert_eq!(added.servers[0].resources, "always");

        // Stale revision must fail
        let stale = change_servers(
            &tmp,
            &ServerChangeRequest {
                revision: "missing".into(),
                action: "remove".into(),
                index: Some(0),
                direction: None,
                name: None,
                address: None,
                icon: None,
                resources: None,
            },
        );
        assert!(stale.is_err());

        // Re-read from disk
        let reread = read_servers(&tmp).unwrap();
        assert_eq!(reread.revision, added.revision);
        assert_eq!(reread.servers[0].address, "mc.hypixel.net");

        let _ = fs::remove_dir_all(&tmp);
    }
}
