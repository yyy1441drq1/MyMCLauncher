const { randomUUID } = require('node:crypto')
const { setTimeout: sleep } = require('node:timers/promises')
const path = require('node:path')
const { safeStorage } = require('electron')
const { offline, MicrosoftAuthenticator, MojangClient, YggdrasilThirdPartyClient } = require('@xmcl/user')
const { request, checked, json, httpsUrl, download, exists } = require('./files')
const { browserAuthorization } = require('./microsoft-browser')

const loginUrl = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/'
const scope = 'XboxLive.signin offline_access'
const mojang = new MojangClient({ fetch: request })
const xbox = new MicrosoftAuthenticator({ fetch: request })
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function seal(data) {
  if (!safeStorage.isEncryptionAvailable()) throw Error('系统加密服务不可用')
  return safeStorage.encryptString(JSON.stringify(data)).toString('base64')
}

function unseal(data) {
  try {
    return JSON.parse(safeStorage.decryptString(Buffer.from(data, 'base64')))
  } catch {
    throw Error('保存的登录信息无法读取，请重新添加账号')
  }
}

async function oauth(route, fields, signal) {
  const response = await request(loginUrl + route, {
    method: 'POST', body: new URLSearchParams(fields), signal,
  })
  return response.json().catch(() => { throw Error('Microsoft 返回了无效的授权响应，请重试') })
}

async function beginMicrosoft(clientId, mode, signal) {
  if (!clientId) throw Error('请先填写已获得 Minecraft 服务访问许可的 Microsoft 应用客户端 ID')
  if (!idPattern.test(clientId)) throw Error('请输入有效的 Microsoft 应用客户端 ID')
  if (!safeStorage.isEncryptionAvailable()) throw Error('系统加密服务不可用')
  if (mode === 'browser') {
    return { ...await browserAuthorization(clientId, scope, loginUrl + 'authorize', signal), clientId, mode }
  }
  const data = await oauth('devicecode', { client_id: clientId, scope }, signal)
  if (!data.device_code || !data.user_code) throw Error(`无法获取 Microsoft 登录码（${data.error || '响应异常'}）`)
  const verification = httpsUrl(data.verification_uri)
  if (!['microsoft.com', 'www.microsoft.com', 'login.microsoftonline.com'].includes(verification.hostname)) throw Error('Microsoft 登录地址无效')
  return { data, verification: verification.toString(), mode, clientId, until: Date.now() + data.expires_in * 1000 }
}

async function deviceToken({ data, clientId, until }, signal) {
  let interval = Math.max(1, data.interval || 5) * 1000
  while (Date.now() + interval < until) {
    await sleep(interval, undefined, { signal })
    const auth = await oauth('token', {
      client_id: clientId, device_code: data.device_code,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    }, signal)
    if (auth.error === 'authorization_pending') continue
    if (auth.error === 'slow_down') {
      interval += 5000
      continue
    }
    if (auth.error === 'authorization_declined') throw Error('你取消了 Microsoft 授权')
    if (auth.error === 'expired_token') break
    if (!auth.access_token) throw Error('设备码授权未完成，请重新获取登录码')
    return auth
  }
  throw Error('登录码已过期，请重新登录')
}

async function finishMicrosoft(transaction, signal, onVerify) {
  const { clientId, mode } = transaction
  const auth = mode === 'browser'
    ? await oauth('token', {
      client_id: clientId, grant_type: 'authorization_code', code: await transaction.response,
      redirect_uri: transaction.redirect, code_verifier: transaction.verifier, scope,
    }, signal)
    : await deviceToken(transaction, signal)
  if (!auth.access_token || !auth.refresh_token) throw Error('无法换取 Microsoft 会话。请检查应用权限、回调配置后重试。')
  signal.throwIfAborted()
  onVerify()
  const { profile, token, expires, xuid } = await microsoftProfile(auth.access_token, signal)
  return {
    id: 'msa-' + profile.id, type: 'microsoft', name: profile.name, profileId: profile.id, clientId,
    secret: seal({ refresh: auth.refresh_token, token, expires, xuid }), ...activeSkin(profile),
  }
}

async function microsoftProfile(msaToken, signal) {
  let login
  let xuid
  try {
    const xbl = await xbox.authenticateXboxLive(msaToken, signal)
    const xsts = await xbox.authorizeXboxLive(xbl.Token, 'rp://api.minecraftservices.com/', signal)
    xuid = xsts.DisplayClaims.xui[0].xid
    login = await xbox.loginMinecraftWithXBox(xsts.DisplayClaims.xui[0].uhs, xsts.Token, signal)
  } catch (error) {
    if (signal?.aborted) throw error
    if (error.status === 403) throw Error('此 Microsoft 应用客户端 ID 需要获得 Minecraft 服务访问许可')
    const xboxCode = String(error.message).match(/21489162(?:33|35|36|37|38)/)?.[0]
    if (xboxCode === '2148916233') throw Error('请先在 Xbox 网站创建玩家档案，再重新登录')
    if (['2148916236', '2148916237', '2148916238'].includes(xboxCode)) throw Error('请检查 Xbox 年龄验证或 Microsoft 家庭权限')
    if (xboxCode === '2148916235') throw Error('当前账号所在地区无法使用 Xbox Live')
    throw Error('暂时无法验证 Xbox 或 Minecraft 会话，请检查网络后重试')
  }
  // A valid Java profile also covers subscription entitlements not listed by the ownership endpoint.
  const profile = await mojang.getProfile(login.access_token, signal).catch((error) => {
    if (signal?.aborted) throw error
    if (error.name === 'ProfileNotFoundError') return null
    throw Error('暂时无法验证 Minecraft Java 玩家档案，请稍后重试')
  })
  if (!profile?.id || !profile.name) {
    const ownership = await mojang.checkGameOwnership(login.access_token, signal).catch(() => null)
    if (!Array.isArray(ownership?.items)) throw Error('暂时无法验证 Minecraft Java 权益，请稍后重试')
    if (ownership.items.some((item) => ['game_minecraft', 'product_minecraft'].includes(item.name))) {
      throw Error('请先在 Minecraft 官方启动器创建 Java 版玩家名，再重新登录')
    }
    throw Error('当前 Microsoft 账号未查到 Minecraft Java 版权益，请确认所选账号')
  }
  return { profile, token: login.access_token, expires: Date.now() + login.expires_in * 1000, xuid }
}

function offlineAccount(value) {
  const name = String(value || '').trim()
  if (!/^[a-zA-Z0-9_]{1,16}$/.test(name)) throw Error('玩家名须为 1–16 位字母、数字或下划线')
  const profile = offline(name).selectedProfile
  return { type: 'offline', id: 'offline-' + profile.id, name, profileId: profile.id }
}

async function thirdParty({ address, username, password }) {
  if (!String(username || '').trim() || !password) throw Error('请输入第三方账号和密码')
  if (!safeStorage.isEncryptionAvailable()) throw Error('系统加密服务不可用')
  const start = httpsUrl(address)
  const response = await checked(start, { redirect: 'error' })
  const server = httpsUrl(new URL(response.headers.get('x-authlib-injector-api-location') || start, start))
  await response.body?.cancel()
  if (server.origin !== start.origin) throw Error('认证服务指向了另一个域名，请直接输入该域名的 Yggdrasil 地址')
  const api = server.toString().replace(/\/$/, '')
  const client = thirdClient(api)
  let auth
  try {
    auth = await client.login({ username: username.trim(), password, clientToken: randomUUID(), requestUser: false })
    if (!auth.selectedProfile && auth.availableProfiles?.length) {
      const profile = auth.availableProfiles[0]
      auth = await json(api + '/authserver/refresh', {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accessToken: auth.accessToken, clientToken: auth.clientToken, selectedProfile: profile }),
      })
    }
  } catch {
    throw Error('第三方登录失败。请检查认证地址、用户名和密码。')
  }
  if (!auth.selectedProfile?.id) throw Error('此账号尚未创建玩家角色')
  const profile = auth.selectedProfile
  return {
    id: randomUUID(), type: 'third', name: profile.name, profileId: profile.id, server: api,
    secret: seal({ token: auth.accessToken, clientToken: auth.clientToken }),
  }
}

const thirdClient = (server) => new YggdrasilThirdPartyClient(server, {
  fetch: (url, options) => request(url, { ...options, redirect: 'error' }),
})

function activeSkin(profile) {
  const skin = profile.skins?.find((item) => item.state === 'ACTIVE')
  return { skin: skin?.url || '', skinModel: skin?.variant?.toLowerCase() === 'slim' ? 'slim' : 'classic' }
}

async function authorize(account, save) {
  const profile = { id: account.profileId, name: account.name }
  if (account.type === 'offline') return { type: 'offline', profile }
  const secret = unseal(account.secret)
  if (account.type === 'third') {
    const client = thirdClient(account.server)
    try {
      if (!await client.validate(secret.token, secret.clientToken)) {
        const result = await client.refresh({ accessToken: secret.token, clientToken: secret.clientToken })
        secret.token = result.accessToken
        secret.clientToken = result.clientToken
        save({ ...account, secret: seal(secret) })
      }
    } catch {
      throw Error('第三方会话验证失败，请检查网络或重新添加账号')
    }
    return { type: account.type, profile, token: secret.token, server: account.server }
  }
  if (!(secret.expires > Date.now() + 60000)) {
    const auth = await oauth('token', {
      client_id: account.clientId, grant_type: 'refresh_token', refresh_token: secret.refresh, scope,
    })
    if (['temporarily_unavailable', 'server_error'].includes(auth.error)) throw Error('Microsoft 暂时无法续期，请稍后重试')
    if (!auth.access_token) throw Error('Microsoft 会话已失效，请重新添加账号')
    const fresh = await microsoftProfile(auth.access_token)
    if (fresh.profile.id.replaceAll('-', '').toLowerCase() !== profile.id.replaceAll('-', '').toLowerCase()) {
      throw Error('返回了不同的 Minecraft 角色，请重新登录此账号')
    }
    Object.assign(profile, { id: fresh.profile.id, name: fresh.profile.name })
    Object.assign(secret, { refresh: auth.refresh_token || secret.refresh, token: fresh.token,
      expires: fresh.expires, xuid: fresh.xuid })
    save({ ...account, name: profile.name, ...activeSkin(fresh.profile), secret: seal(secret) })
  }
  return { type: account.type, profile, token: secret.token, clientId: account.clientId, xuid: secret.xuid }
}

async function agentFor(root, server) {
  const jar = path.join(root, 'java', 'authlib-injector.jar')
  if (!await exists(jar)) {
    const meta = await json('https://authlib-injector.yushi.moe/artifact/latest.json')
    if (new URL(meta.download_url).hostname !== 'authlib-injector.yushi.moe' || !/^[0-9a-f]{64}$/i.test(meta.checksums?.sha256)) {
      throw Error('authlib-injector 校验信息无效')
    }
    await download(meta.download_url, jar, { algorithm: 'sha256', hash: meta.checksums.sha256 })
  }
  return { jar, server }
}

async function updateSkin(account, save, file, slim) {
  const session = await authorize(account, save)
  if (account.type === 'microsoft') {
    await mojang.setSkin('skin.png', file, slim ? 'slim' : 'classic', session.token)
    const profile = await mojang.getProfile(session.token)
    return activeSkin(profile)
  }
  if (account.type === 'third') {
    await thirdClient(account.server).setTexture({
      accessToken: session.token, uuid: session.profile.id, type: 'skin',
      texture: { data: file, metadata: { model: slim ? 'slim' : 'steve' } },
    })
    return {}
  }
  throw Error('请选择 Microsoft 正版或支持皮肤上传的第三方账号')
}

module.exports = { beginMicrosoft, finishMicrosoft, offlineAccount, thirdParty, authorize, agentFor, updateSkin }
