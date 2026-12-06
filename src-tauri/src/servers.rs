use base64::Engine;
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::timeout;

const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
const PACKET_LIMIT: usize = 128 * 1024;

#[derive(Debug, Clone, Serialize)]
pub struct ServerStatus {
    pub online: u64,
    pub max: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
}

pub fn parse_server_address(raw: &str) -> Result<(String, u16, String), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 300 || trimmed.chars().any(|c| c.is_whitespace()) {
        return Err("请输入有效的服务器地址".into());
    }
    let (host, port) = if let Some(rest) = trimmed.strip_prefix('[') {
        let Some((ip, tail)) = rest.split_once(']') else {
            return Err("IPv6 服务器地址格式无效".into());
        };
        let port = if let Some(p) = tail.strip_prefix(':') {
            p.parse::<u16>().map_err(|_| "服务器端口无效")?
        } else if tail.is_empty() {
            25565
        } else {
            return Err("服务器地址格式无效".into());
        };
        (ip.to_string(), port)
    } else if let Some((h, p)) = trimmed.rsplit_once(':') {
        if h.contains(':') {
            (trimmed.to_string(), 25565)
        } else {
            let port = p.parse::<u16>().map_err(|_| "服务器端口无效")?;
            (h.to_string(), port)
        }
    } else {
        (trimmed.to_string(), 25565)
    };
    if host.is_empty() || port == 0 {
        return Err("服务器地址或端口无效".into());
    }
    let canonical = if port == 25565 {
        host.clone()
    } else {
        format!("{host}:{port}")
    };
    Ok((host, port, canonical))
}

fn encode_varint(mut value: u32) -> Vec<u8> {
    let mut out = Vec::with_capacity(5);
    loop {
        let mut byte = (value & 0x7f) as u8;
        value >>= 7;
        if value != 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if value == 0 {
            break;
        }
    }
    out
}

fn read_varint(buf: &[u8], mut offset: usize) -> Result<Option<(usize, usize)>, ()> {
    let mut value: usize = 0;
    for i in 0..5 {
        if offset >= buf.len() {
            return Ok(None);
        }
        let byte = buf[offset];
        offset += 1;
        value |= ((byte & 0x7f) as usize) << (i * 7);
        if (byte & 0x80) == 0 {
            return Ok(Some((value, offset)));
        }
    }
    Err(())
}

fn flatten_chat(node: &Value, depth: usize) -> String {
    if depth > 8 {
        return String::new();
    }
    match node {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Array(arr) => arr.iter().map(|v| flatten_chat(v, depth + 1)).collect(),
        Value::Object(map) => {
            let mut out = map
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if let Some(extra) = map.get("extra") {
                out.push_str(&flatten_chat(extra, depth + 1));
            }
            out
        }
        _ => String::new(),
    }
}

fn strip_mc_codes(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '§' {
            let _ = chars.next();
            continue;
        }
        out.push(c);
    }
    out
}

fn validate_favicon(raw: Option<&str>) -> Option<String> {
    let tag = raw?;
    if tag.len() > 65536 {
        return None;
    }
    let payload = tag.strip_prefix("data:image/png;base64,").unwrap_or(tag);
    let data = base64::engine::general_purpose::STANDARD.decode(payload).ok()?;
    if data.len() < 24 || &data[0..8] != PNG_MAGIC {
        return None;
    }
    let w = u32::from_be_bytes([data[16], data[17], data[18], data[19]]);
    let h = u32::from_be_bytes([data[20], data[21], data[22], data[23]]);
    if w != 64 || h != 64 {
        return None;
    }
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&data)
    ))
}

pub async fn probe_tcp(address: &str) -> bool {
    let Ok((host, port, _)) = parse_server_address(address) else {
        return false;
    };
    timeout(Duration::from_secs(4), TcpStream::connect((host.as_str(), port)))
        .await
        .map(|r| r.is_ok())
        .unwrap_or(false)
}

pub async fn query_server_status(address: &str) -> Option<ServerStatus> {
    let (host, port, _) = parse_server_address(address).ok()?;
    let mut stream = timeout(Duration::from_millis(3500), TcpStream::connect((host.as_str(), port)))
        .await
        .ok()?
        .ok()?;

    let mut handshake = Vec::new();
    handshake.push(0x00); // packet id
    handshake.extend(encode_varint(763)); // protocol
    handshake.extend(encode_varint(host.len() as u32));
    handshake.extend(host.as_bytes());
    handshake.extend(port.to_be_bytes());
    handshake.push(0x01); // next state: status

    let mut packet = encode_varint(handshake.len() as u32);
    packet.extend(handshake);
    packet.extend([0x01, 0x00]); // status request packet

    timeout(Duration::from_millis(2000), stream.write_all(&packet))
        .await
        .ok()?
        .ok()?;

    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let payload: Value = timeout(Duration::from_millis(3500), async {
        loop {
            let n = stream.read(&mut chunk).await.ok()?;
            if n == 0 || buf.len() + n > PACKET_LIMIT {
                return None;
            }
            buf.extend_from_slice(&chunk[..n]);
            if let Ok(Some((frame_len, frame_off))) = read_varint(&buf, 0) {
                let end = frame_off + frame_len;
                if frame_len < 2 || end > PACKET_LIMIT {
                    return None;
                }
                if buf.len() >= end {
                    let pkt = &buf[..end];
                    let (pkt_id, off2) = read_varint(pkt, frame_off).ok()??;
                    if pkt_id != 0 {
                        return None;
                    }
                    let (str_len, off3) = read_varint(pkt, off2).ok()??;
                    if off3 + str_len != end {
                        return None;
                    }
                    let json_str = std::str::from_utf8(&pkt[off3..end]).ok()?;
                    return serde_json::from_str::<Value>(json_str).ok();
                }
            }
        }
    })
    .await
    .ok()??;

    let players = payload.get("players")?;
    let online = players.get("online")?.as_u64()?;
    let max = players.get("max").and_then(|v| v.as_u64()).filter(|&m| m >= online);
    let name = payload.get("description").map(|d| {
        let plain = strip_mc_codes(&flatten_chat(d, 0));
        plain
            .lines()
            .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
            .find(|l| !l.is_empty())
            .unwrap_or_default()
            .chars()
            .take(60)
            .collect::<String>()
    }).filter(|s| !s.is_empty());
    let icon = validate_favicon(payload.get("favicon").and_then(|v| v.as_str()));

    Some(ServerStatus {
        online,
        max,
        name,
        icon,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_addresses_correctly() {
        assert_eq!(parse_server_address("mc.hypixel.net").unwrap(), ("mc.hypixel.net".into(), 25565, "mc.hypixel.net".into()));
        assert_eq!(parse_server_address("127.0.0.1:25566").unwrap(), ("127.0.0.1".into(), 25566, "127.0.0.1:25566".into()));
        assert!(parse_server_address("bad host").is_err());
    }

    #[test]
    fn varint_roundtrips() {
        for v in [0u32, 1, 127, 128, 763, 65535] {
            let enc = encode_varint(v);
            let (dec, len) = read_varint(&enc, 0).unwrap().unwrap();
            assert_eq!(dec, v as usize);
            assert_eq!(len, enc.len());
        }
    }
}
