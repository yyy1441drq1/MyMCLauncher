const { createHash, randomBytes } = require('node:crypto')
const { createServer } = require('node:http')
const { once } = require('node:events')

async function browserAuthorization(clientId, scope, authorizationUrl, signal) {
  signal.throwIfAborted()
  const state = randomBytes(24).toString('base64url')
  const verifier = randomBytes(48).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  let complete
  let fail
  let until
  let redirect
  let settled = false
  const response = new Promise((resolve, reject) => { complete = resolve; fail = reject })
  response.catch(() => {})

  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    let address
    try {
      address = new URL(req.url, redirect)
    } catch {
      res.writeHead(400).end('登录回调地址无效。')
      return
    }
    const result = address.searchParams
    if (req.method !== 'GET' || address.pathname !== '/auth-response' || address.origin !== new URL(redirect).origin ||
        result.get('state') !== state) {
      res.writeHead(400).end('此地址不属于当前的登录请求。')
      return
    }
    const code = result.get('code')
    if (!code || result.has('error')) {
      res.end('本次授权未完成。你可以关闭这个页面，返回 MC 启动器。')
      finish(() => fail(Error(result.get('error') === 'access_denied' ? '你取消了 Microsoft 授权' : 'Microsoft 授权未完成')))
      return
    }
    res.end('已收到 Microsoft 授权。请关闭这个页面，返回 MC 启动器查看验证结果。')
    finish(() => complete(code))
  })
  const abort = () => finish(() => fail(signal.reason))
  function finish(settle) {
    if (settled) return
    settled = true
    clearTimeout(until)
    signal.removeEventListener('abort', abort)
    server.close()
    settle()
  }

  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening', { signal })
    redirect = `http://localhost:${server.address().port}/auth-response`
    signal.addEventListener('abort', abort, { once: true })
    signal.throwIfAborted()
  } catch (error) {
    finish(() => fail(error))
    throw error
  }
  until = setTimeout(() => finish(() => fail(Error('Microsoft 授权已超时，请重试'))), 15 * 60 * 1000)
  until.unref()
  const url = new URL(authorizationUrl)
  url.search = new URLSearchParams({
    client_id: clientId, scope, redirect_uri: redirect, response_type: 'code', response_mode: 'query',
    state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account',
  })
  return { url: url.toString(), response, redirect, verifier }
}

module.exports = { browserAuthorization }
