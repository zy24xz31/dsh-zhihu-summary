import {
  ZhihuError,
  cancelBrowserVerifySession,
  checkActiveAccountHealth,
  completeBrowserVerifySession,
  getBrowserVerifyStatus,
  getInteractiveBrowserCapability,
  getRiskVerificationUrl,
  pollQrLogin,
  startBrowserVerifySession,
  startQrLogin,
  verifyAndSaveCookieString,
} from './zhihu-api.js'
import {
  DEFAULT_SETTINGS,
  getActiveAccount,
  listPublicAccounts,
  readSettings,
  readStoreSafe,
  removeAccount,
  setAccountBlocked,
  switchAccount,
  writeSettings,
} from './store.js'

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8')
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Length', body.length)
  res.end(body)
}

function readBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > maxBytes) {
        const err = new Error('请求体过大')
        err.status = 413
        err.code = 'BAD_INPUT'
        reject(err)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function readJsonBody(req) {
  const buf = await readBody(req)
  if (!buf.length) return {}
  try {
    return JSON.parse(buf.toString('utf8'))
  } catch {
    const err = new Error('JSON 格式不正确')
    err.status = 400
    err.code = 'BAD_INPUT'
    throw err
  }
}

function mapErrorStatus(err) {
  if (Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599) {
    return err.status
  }
  const code = String(err?.code || '')
  if (['BAD_INPUT', 'BAD_COOKIE', 'UNSUPPORTED_URL', 'NO_DESKTOP_BROWSER'].includes(code)) return 400
  if (code === 'NO_ACCOUNT' || code === 'LOGIN_REQUIRED') return 401
  if (code === 'NOT_FOUND') return 404
  if (code === 'RATE_LIMITED') return 429
  if (
    err instanceof ZhihuError ||
    ['RISK_CONTROL', 'HTTP_ERROR', 'NETWORK_ERROR', 'API_PARAMS_REJECTED', 'BROWSER_LAUNCH_FAILED'].includes(code)
  ) {
    return 502
  }
  return 500
}

function isLoopbackHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase()
  if (h === 'localhost' || h === '[::1]') return true
  const parts = h.split('.')
  return parts.length === 4
    && parts[0] === '127'
    && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

function sameOriginOk(req, hasHostAuth = false) {
  try {
    const host = String(req.headers.host || '')
    if (!host || /[\s/@\\]/.test(host)) return false
    if (!hasHostAuth) {
      const hObj = new URL('http://' + host)
      if (!isLoopbackHost(hObj.hostname)) return false
    }
    const sfs = String(req.headers['sec-fetch-site'] || '').toLowerCase()
    if (sfs === 'cross-site') return false
    const pick = String(req.headers.origin || req.headers.referer || '')
    if (!pick) {
      const method = String(req.method || 'GET').toUpperCase()
      if (!hasHostAuth && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        return sfs === 'same-origin'
      }
      return true
    }
    if (pick === 'null') return false
    try {
      const u = new URL(pick)
      const xfp = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase()
      const proto = xfp === 'https' || req.socket?.encrypted ? 'https' : 'http'
      const h = new URL(`${proto}://${host}`)
      if (u.hostname.toLowerCase() !== h.hostname.toLowerCase()) return false
      const hp = h.port || (proto === 'https' ? '443' : '80')
      const up = u.port || (u.protocol === 'https:' ? '443' : '80')
      if (up === hp) return true
      // 兼容反代终结 HTTPS 但未透传 x-forwarded-proto 的标准端口同域名场景
      if (!h.port && !u.port && u.protocol === 'https:' && proto === 'http') return true
      return false
    } catch {
      return false
    }
  } catch {
    return false
  }
}

export function registerWebConsole(ctx) {
  const getConnection = () => {
    const tries = [
      () => (typeof ctx.get === 'function' ? ctx.get('connection') : null),
      () => Reflect.get(ctx, 'connection'),
      () => (ctx.root && typeof ctx.root === 'object' ? ctx.root.connection : null),
    ]
    for (const fn of tries) {
      try {
        const c = fn()
        if (c && typeof c.requestRejection === 'function') return c
      } catch { /* next */ }
    }
    return null
  }

  const fenceReject = (req, res, peer) => {
    // DSH >= 0.2.2-rc.2 / 0.3.x：WebServer 已完成来源与凭据准入并传入 peer
    if (peer !== undefined) {
      if (peer?.principal?.kind !== 'owner') {
        sendJson(res, 403, { ok: false, error: '仅允许宿主 owner 身份访问', errorCode: 'FORBIDDEN' })
        return true
      }
      const sfs = String(req.headers['sec-fetch-site'] || '').toLowerCase()
      const origin = String(req.headers.origin || '').trim().toLowerCase()
      const referer = String(req.headers.referer || '').trim().toLowerCase()
      const isDesktopAppOrigin = origin === 'dsh-app://app' || (!origin && (referer === 'dsh-app://app' || referer.startsWith('dsh-app://app/')))
      if (!isDesktopAppOrigin && (sfs === 'cross-site' || !sameOriginOk(req, true))) {
        sendJson(res, 403, { ok: false, error: '拒绝跨站来源请求', errorCode: 'FORBIDDEN' })
        return true
      }
      return false
    }
    // 兼容旧版 DSH (< 0.2.2-rc.2)：优先调用已移除的 connection.requestRejection
    const conn = getConnection()
    if (conn) {
      try {
        const rej = conn.requestRejection({ headers: req.headers })
        if (rej !== undefined) {
          res.statusCode = typeof rej === 'number' ? rej : 403
          res.end()
          return true
        }
      } catch {
        res.statusCode = 403
        res.end()
        return true
      }
    }
    if (!sameOriginOk(req, Boolean(conn))) {
      sendJson(res, 403, { ok: false, error: '仅允许本机或已鉴权同源访问', errorCode: 'FORBIDDEN' })
      return true
    }
    return false
  }

  const handler = async (req, res, peer) => {
    if (fenceReject(req, res, peer)) return
    const u = new URL(req.url || '/', 'http://127.0.0.1')
    const p = u.pathname

    try {
      if (p === '/zhihu/api/config' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, settings: readSettings(), defaults: DEFAULT_SETTINGS })
      }
      if (p === '/zhihu/api/config' && req.method === 'POST') {
        const body = await readJsonBody(req)
        const patch = body && typeof body.settings === 'object' ? body.settings : body
        const settings = writeSettings(patch, { reset: Boolean(body?.reset) })
        return sendJson(res, 200, { ok: true, settings, defaults: DEFAULT_SETTINGS })
      }
      if (p === '/zhihu/api/status' && req.method === 'GET') {
        const { store, error: storeError } = readStoreSafe()
        const cap = getInteractiveBrowserCapability()
        return sendJson(res, 200, {
          ok: true,
          accounts: listPublicAccounts(store),
          activeId: getActiveAccount(store)?.id || '',
          riskUrl: getRiskVerificationUrl(),
          browserVerify: { available: cap.available, hasChromium: cap.hasChromium, reason: cap.reason },
          browserSession: getBrowserVerifyStatus(),
          ...(storeError ? { storeError } : {}),
          settings: readSettings(),
          defaults: DEFAULT_SETTINGS,
        })
      }
      if (p === '/zhihu/api/browser-verify/start' && req.method === 'POST') {
        const { mode, accountId } = await readJsonBody(req)
        const session = await startBrowserVerifySession({ mode: mode || 'account', accountId: String(accountId || '') })
        return sendJson(res, 200, { ok: true, session })
      }
      if (p === '/zhihu/api/browser-verify/status' && req.method === 'GET') {
        const id = u.searchParams.get('id') || ''
        return sendJson(res, 200, { ok: true, session: getBrowserVerifyStatus(id) })
      }
      if (p === '/zhihu/api/browser-verify/complete' && req.method === 'POST') {
        const { id } = await readJsonBody(req)
        const session = await completeBrowserVerifySession(String(id || ''))
        return sendJson(res, 200, { ok: true, session })
      }
      if (p === '/zhihu/api/browser-verify/cancel' && req.method === 'POST') {
        const { id } = await readJsonBody(req)
        const session = await cancelBrowserVerifySession(String(id || ''))
        return sendJson(res, 200, { ok: true, session })
      }
      if (p === '/zhihu/api/account/switch' && req.method === 'POST') {
        const { id } = await readJsonBody(req)
        const acc = switchAccount(String(id || ''))
        return sendJson(res, 200, { ok: true, activeId: acc.id })
      }
      if (p === '/zhihu/api/account/delete' && req.method === 'POST') {
        const { id } = await readJsonBody(req)
        const removed = removeAccount(String(id || ''))
        if (!removed) return sendJson(res, 404, { ok: false, error: '找不到要删除的账号', errorCode: 'NOT_FOUND' })
        return sendJson(res, 200, { ok: true })
      }
      if (p === '/zhihu/api/account/unblock' && req.method === 'POST') {
        const { id } = await readJsonBody(req)
        const targetId = String(id || getActiveAccount()?.id || '')
        if (targetId) setAccountBlocked(targetId, null)
        return sendJson(res, 200, { ok: true })
      }
      if (p === '/zhihu/api/account/check' && req.method === 'POST') {
        const account = await checkActiveAccountHealth()
        return sendJson(res, 200, { ok: true, account })
      }
      if (p === '/zhihu/api/cookie-login' && req.method === 'POST') {
        const { cookie, label } = await readJsonBody(req)
        const account = await verifyAndSaveCookieString(cookie, label)
        return sendJson(res, 200, { ok: true, account })
      }
      if (p === '/zhihu/api/qr/start' && req.method === 'POST') {
        const { inheritAttemptId, useChromiumPrewarm } = await readJsonBody(req)
        const attempt = await startQrLogin({ inheritAttemptId, useChromiumPrewarm })
        return sendJson(res, 200, { ok: true, ...attempt })
      }
      if (p === '/zhihu/api/qr/poll' && req.method === 'GET') {
        const id = u.searchParams.get('id') || ''
        return sendJson(res, 200, await pollQrLogin(id))
      }
      return sendJson(res, 404, { ok: false, error: `未知路由 ${req.method} ${p}`, errorCode: 'NOT_FOUND' })
    } catch (err) {
      return sendJson(res, mapErrorStatus(err), {
        ok: false,
        error: err?.message || String(err),
        errorCode: err?.code || 'INTERNAL_ERROR',
      })
    }
  }

  return ctx.webServer.register({
    name: 'dsh-zhihu-summary-console',
    kind: 'prefix',
    path: '/zhihu',
    auth: 'required',
    handler,
  })
}
