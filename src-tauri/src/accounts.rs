use base64::Engine;
use md5::{Digest as Md5Digest, Md5};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;
use std::collections::HashMap;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
};

pub const DEFAULT_MICROSOFT_CLIENT_ID: &str = "e88494fa-fb37-48b8-ae66-77f0016a8e7a";
const OAUTH_BASE: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0/";
const OAUTH_SCOPE: &str = "XboxLive.signin offline_access";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    #[serde(rename = "type")]
    pub account_type: String,
    pub name: String,
    pub profile_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secret: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skin: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skin_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_skin: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginStatusView {
    pub id: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct MsaSecret {
    refresh: String,
    token: String,
    expires: u64,
    xuid: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ThirdSecret {
    token: String,
    #[serde(rename = "clientToken")]
    client_token: String,
}

#[derive(Debug, Clone)]
pub struct AuthorizedSession {
    pub account_type: String,
    pub name: String,
    pub uuid: String,
    pub token: String,
    pub xuid: String,
    pub client_id: String,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Native Windows DPAPI encryption (no Electron safeStorage needed)
pub fn dpapi_seal(plain: &[u8]) -> Result<String, String> {
    unsafe {
        let mut input = CRYPT_INTEGER_BLOB {
            cbData: plain.len() as u32,
            pbData: plain.as_ptr() as *mut u8,
        };
        let mut output = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };
        let ok = CryptProtectData(
            &mut input,
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        );
        if ok == 0 || output.pbData.is_null() {
            return Err("Windows 系统加密服务不可用".into());
        }
        let bytes = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData as _);
        Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
    }
}

pub fn dpapi_unseal(encoded: &str) -> Result<Vec<u8>, String> {
    let raw = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| "保存的登录信息格式无效，请重新添加账号")?;
    unsafe {
        let mut input = CRYPT_INTEGER_BLOB {
            cbData: raw.len() as u32,
            pbData: raw.as_ptr() as *mut u8,
        };
        let mut output = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };
        let ok = CryptUnprotectData(
            &mut input,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        );
        if ok == 0 || output.pbData.is_null() {
            return Err("保存的登录信息无法解密，请重新添加账号".into());
        }
        let bytes = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData as _);
        Ok(bytes)
    }
}

/// Exact Minecraft offline UUID v3: MD5("OfflinePlayer:" + name)
pub fn offline_uuid(name: &str) -> String {
    let mut hasher = Md5::new();
    hasher.update(format!("OfflinePlayer:{name}").as_bytes());
    let mut bytes: [u8; 16] = hasher.finalize().into();
    bytes[6] = (bytes[6] & 0x0f) | 0x30;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    hex::encode(bytes)
}

pub fn offline_account(raw_name: &str) -> Result<Account, String> {
    let name = raw_name.trim();
    if name.is_empty()
        || name.len() > 16
        || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return Err("玩家名须为 1–16 位字母、数字或下划线".into());
    }
    let uuid = offline_uuid(name);
    Ok(Account {
        id: format!("offline-{uuid}"),
        account_type: "offline".into(),
        name: name.to_string(),
        profile_id: uuid,
        client_id: None,
        server: None,
        secret: None,
        skin: None,
        skin_model: None,
        local_skin: None,
    })
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(val) = u8::from_str_radix(
                std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or(""),
                16,
            ) {
                out.push(val);
                i += 3;
                continue;
            }
        }
        if bytes[i] == b'+' {
            out.push(b' ');
        } else {
            out.push(bytes[i]);
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn parse_query(query: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            map.insert(percent_decode(k), percent_decode(v));
        }
    }
    map
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(format!("PIZZA-Launcher/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())
}

async fn exchange_xbox_and_minecraft(
    client: &reqwest::Client,
    msa_token: &str,
) -> Result<(String, String, String, u64, String, String, String), String> {
    // 1. Xbox Live
    let xbl: Value = client
        .post("https://user.auth.xboxlive.com/user/authenticate")
        .json(&json!({
            "Properties": {
                "AuthMethod": "RPS",
                "SiteName": "user.auth.xboxlive.com",
                "RpsTicket": format!("d={msa_token}")
            },
            "RelyingParty": "http://auth.xboxlive.com",
            "TokenType": "JWT"
        }))
        .send()
        .await
        .map_err(|e| format!("Xbox Live 登录请求失败：{e}"))?
        .json()
        .await
        .map_err(|_| "Xbox Live 返回了无效响应")?;

    let xbl_token = xbl
        .get("Token")
        .and_then(|v| v.as_str())
        .ok_or("无法获取 Xbox Live 令牌")?;

    // 2. XSTS
    let xsts_resp = client
        .post("https://xsts.auth.xboxlive.com/xsts/authorize")
        .json(&json!({
            "Properties": {
                "SandboxId": "RETAIL",
                "UserTokens": [xbl_token]
            },
            "RelyingParty": "rp://api.minecraftservices.com/",
            "TokenType": "JWT"
        }))
        .send()
        .await
        .map_err(|e| format!("XSTS 验证失败：{e}"))?;

    let xsts: Value = xsts_resp
        .json()
        .await
        .map_err(|_| "XSTS 返回了无效响应")?;

    if let Some(xerr) = xsts.get("XErr").and_then(|v| v.as_u64()) {
        return Err(match xerr {
            2148916233 => "请先在 Xbox 网站创建玩家档案，再重新登录".into(),
            2148916235 => "当前账号所在地区无法使用 Xbox Live".into(),
            2148916236..=2148916238 => "请检查 Xbox 年龄验证或 Microsoft 家庭权限".into(),
            _ => format!("Xbox 认证拒绝（错误码 {xerr}）"),
        });
    }

    let xsts_token = xsts
        .get("Token")
        .and_then(|v| v.as_str())
        .ok_or("无法获取 XSTS 令牌")?;
    let xui = xsts
        .pointer("/DisplayClaims/xui/0")
        .ok_or("缺少 Xbox 用户声明")?;
    let uhs = xui.get("uhs").and_then(|v| v.as_str()).ok_or("缺少 Xbox UHS")?;
    let xuid = xui.get("xid").and_then(|v| v.as_str()).unwrap_or("").to_string();

    // 3. Minecraft Services login
    let mc_login: Value = client
        .post("https://api.minecraftservices.com/authentication/login_with_xbox")
        .json(&json!({
            "identityToken": format!("XBL3.0 x={uhs};{xsts_token}")
        }))
        .send()
        .await
        .map_err(|e| format!("Minecraft 会话登录失败：{e}"))?
        .json()
        .await
        .map_err(|_| "Minecraft 登录响应无效")?;

    let mc_token = mc_login
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or("无法换取 Minecraft 访问令牌")?
        .to_string();
    let expires_in = mc_login.get("expires_in").and_then(|v| v.as_u64()).unwrap_or(86400);
    let expires = now_ms() + expires_in * 1000;

    // 4. Minecraft Java Profile
    let profile: Value = client
        .get("https://api.minecraftservices.com/minecraft/profile")
        .bearer_auth(&mc_token)
        .send()
        .await
        .map_err(|e| format!("获取 Minecraft 档案失败：{e}"))?
        .json()
        .await
        .map_err(|_| "Minecraft 玩家档案响应无效")?;

    let profile_id = profile
        .get("id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or("当前 Microsoft 账号未查到 Minecraft Java 玩家档案")?
        .to_string();
    let profile_name = profile
        .get("name")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or("未获取到玩家名称")?
        .to_string();

    let (skin_url, skin_model) = profile
        .get("skins")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.iter().find(|s| s.get("state").and_then(|v| v.as_str()) == Some("ACTIVE")))
        .map(|s| {
            let url = s.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let variant = s.get("variant").and_then(|v| v.as_str()).unwrap_or("classic");
            let model = if variant.eq_ignore_ascii_case("slim") { "slim" } else { "classic" };
            (url, model.to_string())
        })
        .unwrap_or_else(|| (String::new(), "classic".to_string()));

    Ok((profile_id, profile_name, mc_token, expires, xuid, skin_url, skin_model))
}

pub async fn run_microsoft_browser_login(
    client_id: &str,
    on_url: impl FnOnce(String),
    on_verifying: impl FnOnce(),
) -> Result<Account, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("无法监听本地授权回调端口：{e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect = format!("http://localhost:{port}/auth-response");

    let verifier = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .encode(Sha256::digest(verifier.as_bytes()));
    let state_token = uuid::Uuid::new_v4().simple().to_string();

    let auth_url = format!(
        "{}authorize?client_id={}&response_type=code&redirect_uri={}&scope={}&state={}&code_challenge={}&code_challenge_method=S256&prompt=select_account",
        OAUTH_BASE,
        percent_encode(client_id),
        percent_encode(&redirect),
        percent_encode(OAUTH_SCOPE),
        percent_encode(&state_token),
        percent_encode(&challenge),
    );

    on_url(auth_url.clone());
    let _ = open::that(&auth_url);

    let code = tokio::time::timeout(Duration::from_secs(300), async {
        loop {
            let (mut socket, _) = listener.accept().await.map_err(|e| e.to_string())?;
            let mut buf = [0u8; 4096];
            let n = socket.read(&mut buf).await.map_err(|e| e.to_string())?;
            let req = String::from_utf8_lossy(&buf[..n]);
            let first_line = req.lines().next().unwrap_or("");
            let path = first_line.split_whitespace().nth(1).unwrap_or("");
            let Some((route, query)) = path.split_once('?') else {
                let _ = socket.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n").await;
                continue;
            };
            if route != "/auth-response" {
                let _ = socket.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n").await;
                continue;
            }
            let params = parse_query(query);
            let ok_html = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n<!doctype html><meta charset=utf-8><body style='font-family:sans-serif;display:grid;place-items:center;height:100vh'><h2>PIZZA 授权已完成，可以关闭此页面并返回启动器</h2></body>";
            let _ = socket.write_all(ok_html.as_bytes()).await;

            if params.get("state").map(|s| s.as_str()) != Some(state_token.as_str()) {
                return Err("Microsoft 授权回调状态校验失败".into());
            }
            if let Some(err) = params.get("error") {
                return Err(if err == "access_denied" {
                    "你取消了 Microsoft 授权".into()
                } else {
                    format!("Microsoft 授权失败（{err}）")
                });
            }
            if let Some(c) = params.get("code").filter(|s| !s.is_empty()) {
                return Ok(c.clone());
            }
            return Err("未收到 Microsoft 授权码".into());
        }
    })
    .await
    .map_err(|_| "Microsoft 登录超时，请重试".to_string())??;

    on_verifying();
    let client = http_client()?;
    let token_resp: Value = client
        .post(format!("{OAUTH_BASE}token"))
        .form(&[
            ("client_id", client_id),
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("redirect_uri", &redirect),
            ("code_verifier", &verifier),
            ("scope", OAUTH_SCOPE),
        ])
        .send()
        .await
        .map_err(|e| format!("换取 Microsoft 令牌失败：{e}"))?
        .json()
        .await
        .map_err(|_| "Microsoft 令牌响应格式无效")?;

    let msa_token = token_resp
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or("无法换取 Microsoft 会话令牌")?;
    let refresh_token = token_resp
        .get("refresh_token")
        .and_then(|v| v.as_str())
        .ok_or("未获取到 Microsoft 刷新令牌")?
        .to_string();

    let (profile_id, profile_name, mc_token, expires, xuid, skin, skin_model) =
        exchange_xbox_and_minecraft(&client, msa_token).await?;

    let secret_json = serde_json::to_vec(&MsaSecret {
        refresh: refresh_token,
        token: mc_token,
        expires,
        xuid,
    })
    .map_err(|e| e.to_string())?;

    Ok(Account {
        id: format!("msa-{profile_id}"),
        account_type: "microsoft".into(),
        name: profile_name,
        profile_id,
        client_id: Some(client_id.to_string()),
        server: None,
        secret: Some(dpapi_seal(&secret_json)?),
        skin: if skin.is_empty() { None } else { Some(skin) },
        skin_model: Some(skin_model),
        local_skin: None,
    })
}

pub async fn authorize_account(account: &Account) -> Result<(AuthorizedSession, Option<Account>), String> {
    if account.account_type == "offline" {
        return Ok((
            AuthorizedSession {
                account_type: "offline".into(),
                name: account.name.clone(),
                uuid: account.profile_id.clone(),
                token: "0".into(),
                xuid: "0".into(),
                client_id: String::new(),
            },
            None,
        ));
    }

    let raw_secret = account
        .secret
        .as_deref()
        .ok_or("账号缺少加密凭据，请重新登录")?;
    let bytes = dpapi_unseal(raw_secret)?;

    if account.account_type == "third" {
        let sec: ThirdSecret =
            serde_json::from_slice(&bytes).map_err(|_| "第三方账号凭据损坏，请重新登录")?;
        return Ok((
            AuthorizedSession {
                account_type: "third".into(),
                name: account.name.clone(),
                uuid: account.profile_id.clone(),
                token: sec.token,
                xuid: "0".into(),
                client_id: String::new(),
            },
            None,
        ));
    }

    let mut sec: MsaSecret =
        serde_json::from_slice(&bytes).map_err(|_| "Microsoft 凭据损坏，请重新登录")?;
    let client_id = account
        .client_id
        .as_deref()
        .unwrap_or(DEFAULT_MICROSOFT_CLIENT_ID);

    if sec.expires > now_ms() + 60_000 {
        return Ok((
            AuthorizedSession {
                account_type: "microsoft".into(),
                name: account.name.clone(),
                uuid: account.profile_id.clone(),
                token: sec.token,
                xuid: sec.xuid,
                client_id: client_id.to_string(),
            },
            None,
        ));
    }

    // Refresh expired Microsoft token
    let client = http_client()?;
    let refreshed: Value = client
        .post(format!("{OAUTH_BASE}token"))
        .form(&[
            ("client_id", client_id),
            ("grant_type", "refresh_token"),
            ("refresh_token", &sec.refresh),
            ("scope", OAUTH_SCOPE),
        ])
        .send()
        .await
        .map_err(|e| format!("续期 Microsoft 登录失败：{e}"))?
        .json()
        .await
        .map_err(|_| "Microsoft 续期响应无效")?;

    let msa_token = refreshed
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or("Microsoft 会话已失效，请重新登录账号")?;
    if let Some(next_refresh) = refreshed.get("refresh_token").and_then(|v| v.as_str()) {
        sec.refresh = next_refresh.to_string();
    }

    let (profile_id, profile_name, mc_token, expires, xuid, skin, skin_model) =
        exchange_xbox_and_minecraft(&client, msa_token).await?;

    sec.token = mc_token.clone();
    sec.expires = expires;
    sec.xuid = xuid.clone();

    let updated_secret = dpapi_seal(&serde_json::to_vec(&sec).map_err(|e| e.to_string())?)?;
    let mut updated = account.clone();
    updated.name = profile_name.clone();
    updated.profile_id = profile_id.clone();
    updated.secret = Some(updated_secret);
    if !skin.is_empty() {
        updated.skin = Some(skin);
    }
    updated.skin_model = Some(skin_model);

    Ok((
        AuthorizedSession {
            account_type: "microsoft".into(),
            name: profile_name,
            uuid: profile_id,
            token: mc_token,
            xuid,
            client_id: client_id.to_string(),
        },
        Some(updated),
    ))
}

pub async fn third_party_login(
    address: &str,
    username: &str,
    password: &str,
) -> Result<Account, String> {
    let user = username.trim();
    if user.is_empty() || password.is_empty() {
        return Err("请输入第三方账号和密码".into());
    }
    let trimmed = address.trim().trim_end_matches('/');
    if !trimmed.starts_with("https://") && !trimmed.starts_with("http://") {
        return Err("请输入有效的 Yggdrasil 认证地址（https://...）".into());
    }
    let client = http_client()?;
    let probe = client
        .get(trimmed)
        .send()
        .await
        .map_err(|e| format!("无法连接第三方认证服务器：{e}"))?;
    let api = probe
        .headers()
        .get("x-authlib-injector-api-location")
        .and_then(|v| v.to_str().ok())
        .map(|loc| {
            if loc.starts_with("http") {
                loc.trim_end_matches('/').to_string()
            } else {
                format!("{}/{}", trimmed, loc.trim_start_matches('/'))
            }
        })
        .unwrap_or_else(|| trimmed.to_string());

    let client_token = uuid::Uuid::new_v4().to_string();
    let resp: Value = client
        .post(format!("{api}/authserver/authenticate"))
        .json(&json!({
            "agent": { "name": "Minecraft", "version": 1 },
            "username": user,
            "password": password,
            "clientToken": client_token,
            "requestUser": false
        }))
        .send()
        .await
        .map_err(|_| "第三方登录失败，请检查认证地址和网络")?
        .json()
        .await
        .map_err(|_| "第三方登录失败，请检查用户名和密码")?;

    let access_token = resp
        .get("accessToken")
        .and_then(|v| v.as_str())
        .ok_or("第三方登录失败，请检查用户名和密码")?
        .to_string();
    let profile = resp
        .get("selectedProfile")
        .or_else(|| resp.pointer("/availableProfiles/0"))
        .ok_or("此账号尚未创建玩家角色")?;
    let profile_id = profile.get("id").and_then(|v| v.as_str()).ok_or("角色 ID 无效")?.to_string();
    let name = profile.get("name").and_then(|v| v.as_str()).ok_or("角色名称无效")?.to_string();

    let sec = serde_json::to_vec(&ThirdSecret {
        token: access_token,
        client_token,
    })
    .map_err(|e| e.to_string())?;

    Ok(Account {
        id: uuid::Uuid::new_v4().to_string(),
        account_type: "third".into(),
        name,
        profile_id,
        client_id: None,
        server: Some(api),
        secret: Some(dpapi_seal(&sec)?),
        skin: None,
        skin_model: None,
        local_skin: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offline_uuid_matches_minecraft_spec() {
        let acc = offline_account("Steve").unwrap();
        assert_eq!(acc.account_type, "offline");
        assert_eq!(acc.name, "Steve");
        // Known Minecraft OfflinePlayer:Steve UUID v3
        assert_eq!(acc.profile_id, "5627dd98e6be3c21b8a8e92344183641");
    }

    #[test]
    fn dpapi_roundtrips_secret() {
        let secret = b"hello-pizza-secret-token";
        let sealed = dpapi_seal(secret).unwrap();
        let unsealed = dpapi_unseal(&sealed).unwrap();
        assert_eq!(unsealed, secret);
    }
}
