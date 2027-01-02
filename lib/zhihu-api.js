import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import QRCode from 'qrcode'
import { signHeaders } from './sign.js'
import {
  cleanHtml,
  cleanupImageCache,
  decodeHtmlEntities,
  downloadZhihuImages,
  extractHtmlWithImages,
  isAllowedZhimgUrl,
  normalizeZhihuImgUrl,
  resolveImageMode,
} from './images.js'
export {
  cleanHtml,
  cleanupImageCache,
  decodeHtmlEntities,
  downloadZhihuImages,
  extractHtmlWithImages,
  isAllowedZhimgUrl,
  resolveImageMode,
}
import {
  DEFAULT_UA,
  applyCookiePatch,
  cookieHeader,
  getActiveAccount,
  parseCookieString,
  parseSingleSetCookie,
  readArticleDraftIndex,
  readSettings,
  readStore,
  readStoreSafe,
  removeArticleDraftIndex,
  sanitizeCookies,
  setAccountBlocked,
  updateAccountCookies,
  upsertAccount,
  upsertArticleDraftIndex,
} from './store.js'

const ORIGIN = 'https://www.zhihu.com'
const ZHUANLAN = 'https://zhuanlan.zhihu.com'
const API_ORIGIN = 'https://api.zhihu.com'

function findChromiumExecutable() {
  const candidates = []
  const push = (p) => { if (p && !candidates.includes(p)) candidates.push(p) }
  push(process.env.DSH_CHROME_PATH)
  push(process.env.CHROME_PATH)
  push(process.env.PUPPETEER_EXECUTABLE_PATH)

  const home = homedir()
  if (process.platform === 'win32') {
    const pf64 = process.env.ProgramW6432 || ''
    const pf = process.env.ProgramFiles || 'C:\\Program Files'
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
    const local = process.env.LOCALAPPDATA || join(home, 'AppData', 'Local')
    if (pf64) push(join(pf64, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    push(join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    push(join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    push(join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    push(join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    push(join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    if (pf64) push(join(pf64, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    push(join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    push(join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'))
    const pwDir = join(local, 'ms-playwright')
    try {
      for (const d of readdirSync(pwDir)) {
        if (/^chromium/i.test(d)) {
          push(join(pwDir, d, 'chrome-win64', 'chrome.exe'))
          push(join(pwDir, d, 'chrome-win', 'chrome.exe'))
        }
      }
    } catch { /* ignore */ }
  } else if (process.platform === 'darwin') {
    push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge')
    push('/Applications/Chromium.app/Contents/MacOS/Chromium')
  } else {
    const pwDir = join(home, '.cache', 'ms-playwright')
    try {
      for (const d of readdirSync(pwDir)) {
        if (/^chromium/i.test(d)) {
          push(join(pwDir, d, 'chrome-linux', 'chrome'))
          push(join(pwDir, d, 'chrome-linux64', 'chrome'))
        }
      }
    } catch { /* ignore */ }
    push(join(home, '.dsh', 'aistudio', 'runtime', 'camoufox', 'browser', 'chrome'))
    push('/usr/bin/google-chrome')
    push('/usr/bin/chromium')
    push('/usr/bin/chromium-browser')
  }
  return candidates.find((p) => existsSync(p)) || ''
}

const SETTINGS_ENTRY_HINT = '网页端「设置 → 知乎总结」或手机端「知乎账号与设置」面板'

export class ZhihuError extends Error {
  constructor(code, message, detail = {}) {
    super(message)
    this.name = 'ZhihuError'
    this.code = code
    this.detail = detail
  }
}

function isFatalZhihuError(err) {
  return err instanceof ZhihuError && ['RISK_CONTROL', 'LOGIN_REQUIRED', 'RATE_LIMITED', 'NO_ACCOUNT'].includes(err.code)
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function jitterDelay(min = 600, max = 1200) {
  return sleep(min + Math.floor(Math.random() * (max - min + 1)))
}

function buildImageFields(images, maxList = 8, totalCount = 0) {
  if (!Array.isArray(images) || images.length === 0) return {}
  const count = Math.max(images.length, Number(totalCount) || 0)
  const sliced = images.slice(0, maxList)
  return {
    imageCount: count,
    ...(count > sliced.length ? { imagesTruncated: true } : {}),
    images: sliced,
  }
}

function extractPinImages(p) {
  const out = []
  const seen = new Set()
  const arr = Array.isArray(p?.content) ? p.content : []
  for (const seg of arr) {
    if (!seg) continue
    if (seg.type === 'image') {
      const url = normalizeZhihuImgUrl(seg.url || seg.original_url)
      const orig = normalizeZhihuImgUrl(seg.original_url || seg.url)
      if (!url) continue
      const key = url.split('?')[0]
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        index: out.length + 1,
        url,
        ...(orig && orig !== url ? { originalUrl: orig } : {}),
      })
    } else if (seg.type === 'video') {
      const cover = normalizeZhihuImgUrl(seg.cover_info?.thumbnail || seg.cover_info?.url || seg.thumbnail || '')
      if (!cover) continue
      const key = cover.split('?')[0]
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        index: out.length + 1,
        url: cover,
        caption: '视频封面',
      })
    }
  }
  return out
}

function formatPinSegments(contentArr) {
  if (!Array.isArray(contentArr)) return ''
  return contentArr.map((seg) => {
    if (!seg) return ''
    if (seg.type === 'image') return ''
    if (seg.type === 'video') {
      const dur = Number(seg.duration) > 0 ? `${Math.round(Number(seg.duration))}秒` : ''
      const title = cleanHtml(seg.title || '', 120)
      const pl = seg.playlist || {}
      const playUrl = pl.hd?.play_url || pl.sd?.play_url || pl.ld?.play_url || seg.play_url || ''
      const label = [title ? `视频:${title}` : '视频', dur].filter(Boolean).join(' ')
      return playUrl ? `[${label}] ${playUrl}` : `[${label}]`
    }
    if (seg.type === 'link') return seg.title ? `${seg.title} ${seg.url || ''}`.trim() : (seg.url ? `[链接:${seg.url}]` : '')
    return seg.content || seg.own_text || (seg.url ? `[链接:${seg.url}]` : '')
  }).filter(Boolean).join('\n')
}

function sliceText(fullText, { offset = 0, maxChars = 60000 } = {}) {
  const text = String(fullText || '')
  const totalLength = text.length
  const start = Math.max(0, Math.min(totalLength, Math.trunc(Number(offset) || 0)))
  const limit = Math.max(200, Math.min(200000, Math.trunc(Number(maxChars) || 60000)))
  const content = text.slice(start, start + limit)
  const nextOffset = start + content.length
  const truncated = nextOffset < totalLength
  return {
    content,
    totalLength,
    offset: start,
    nextOffset: truncated ? nextOffset : null,
    truncated,
  }
}

export function extractUrlFromText(input) {
  const raw = String(input || '').trim()
  if (!raw) return ''
  const m = raw.match(/https?:\/\/[^\s<>"'\])）】」》”’]+/i)
  if (m) return m[0].replace(/[.,;:!?，。；：！？）)】」》”’]+$/, '')
  const bare = raw.match(/(?:^|[\s（(【「《"'])((?:[A-Za-z0-9-]+\.)*zhihu\.com\/[^\s<>"'\])）】」》”’]+|zhihu\.app\.link\/[^\s<>"'\])）】」》”’]+)/i)
  if (bare?.[1]) {
    return `https://${bare[1].replace(/[.,;:!?，。；：！？）)】」》”’]+$/, '')}`
  }
  return raw
}

function normalizeZhihuApiUrl(url) {
  const s = String(url || '').trim()
  if (!s) return ''
  return s.replace(/^http:\/\/((?:[^/]+\.)?zhihu\.com\/)/i, 'https://$1')
}

function parseSetCookies(res) {
  const out = {}
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
  for (const line of list) {
    Object.assign(out, parseSingleSetCookie(line))
  }
  return out
}

function buildHeaders(url, account, extra = {}, body = '') {
  const dc0 = account?.cookies?.d_c0 || ''
  const signed = signHeaders(url, dc0, body, account?.cookies?.['x-zst-81'] || '')
  const ua = account?.userAgent || DEFAULT_UA
  const cookie = cookieHeader(account?.cookies)
  const headers = {
    'User-Agent': ua,
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Referer': `${ORIGIN}/`,
    'Origin': ORIGIN,
    ...signed,
    ...extra,
  }
  if (account?.cookies?._xsrf) headers['x-xsrftoken'] = account.cookies._xsrf
  if (cookie) headers['Cookie'] = cookie
  return headers
}

function requireActiveAccount() {
  const acc = getActiveAccount()
  if (!acc || !acc.cookies?.z_c0) {
    throw new ZhihuError('NO_ACCOUNT', `还没有登录知乎账号。请先在${SETTINGS_ENTRY_HINT}完成登录。`)
  }
  return acc
}

function parseZhihuJson(text) {
  if (!text) return null
  return JSON.parse(text, (_k, v, ctx) => {
    if (
      typeof v === 'number' &&
      !Number.isSafeInteger(v) &&
      ctx?.source &&
      /^-?\d+$/.test(ctx.source)
    ) {
      return ctx.source
    }
    return v
  })
}

async function zhihuFetchJson(url, { account, method = 'GET', body, extraHeaders = {}, timeoutMs = 15000, allowEmpty = false, allowBlocked = false } = {}) {
  url = normalizeZhihuApiUrl(url) || url
  const acc = account || requireActiveAccount()
  if (!allowBlocked && acc?.blocked && ['LOGIN_REQUIRED', 'RATE_LIMITED'].includes(acc.blocked.code)) {
    throw new ZhihuError(
      acc.blocked.code,
      `当前账号「${acc.name}」已暂停请求（${acc.blocked.message || acc.blocked.code}）。请在${SETTINGS_ENTRY_HINT}处理或点击「检测连通性」恢复。`,
      { blocked: acc.blocked }
    )
  }
  const headers = buildHeaders(url, acc, extraHeaders, body)
  if (body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json'
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  let res
  let text
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
      signal: ctrl.signal,
      redirect: 'manual',
    })
    text = await res.text()
  } catch (err) {
    const msg = err?.name === 'AbortError' ? `请求超时（${Math.round(timeoutMs / 1000)}s）` : (err?.message || '网络超时')
    throw new ZhihuError('NETWORK_ERROR', `请求知乎失败：${msg}`, { url })
  } finally {
    clearTimeout(timer)
  }

  const freshCookies = parseSetCookies(res)
  if (Object.keys(freshCookies).length && acc?.id) {
    applyCookiePatch(acc.cookies, freshCookies)
    if (acc.id !== 'tmp') {
      try { updateAccountCookies(acc.id, freshCookies) } catch { /* ignore store write failure */ }
    }
  }
  let data = null
  try { data = parseZhihuJson(text) } catch { /* non-JSON */ }
  const errCode = Number(data?.error?.code)
  const locHeader = String(res.headers.get('location') || '').trim()
  const redirect = data?.error?.redirect || locHeader || ''

  if (
    res.status === 401 ||
    errCode === 100 ||
    errCode === 401 ||
    (res.status >= 300 && res.status < 400 && /\/signin\b/i.test(locHeader))
  ) {
    if (acc?.id) setAccountBlocked(acc.id, { code: 'LOGIN_REQUIRED', message: '登录凭证已失效，请重新登录', redirect: `${ORIGIN}/signin` })
    throw new ZhihuError('LOGIN_REQUIRED', `知乎登录态已失效（HTTP ${res.status}），请在${SETTINGS_ENTRY_HINT}重新扫码或更新 Cookie。`, { httpStatus: res.status })
  }
  if (res.status === 429) {
    if (acc?.id) setAccountBlocked(acc.id, { code: 'RATE_LIMITED', message: '请求过于频繁，已自动暂停', redirect: '' })
    throw new ZhihuError('RATE_LIMITED', `知乎限流（HTTP 429），已立即暂停请求以保护账号。请稍后在${SETTINGS_ENTRY_HINT}解除暂停。`, { httpStatus: 429 })
  }
  if (errCode === 10003) {
    throw new ZhihuError('API_PARAMS_REJECTED', `知乎接口拒绝了当前请求签名或参数（错误码 10003）：${data?.error?.message || '请求参数异常'}`, { httpStatus: res.status, errCode: 10003 })
  }
  if (
    res.status === 403 ||
    [40352, 40362, 62, 10001, 10002].includes(errCode) ||
    /unhuman|zh-zse-ck|安全验证/.test(text.slice(0, 800)) ||
    (res.status >= 300 && res.status < 400 && /unhuman|zh-zse-ck|安全验证/i.test(locHeader))
  ) {
    const msg = data?.error?.message || (res.status === 403 || (res.status >= 300 && res.status < 400) ? '知乎触发了安全/环境验证' : `错误码 ${errCode}`)
    const riskRedirect = normalizeRiskUrl(redirect, text)
    if (acc?.id) setAccountBlocked(acc.id, { code: 'RISK_CONTROL', message: msg, redirect: riskRedirect })
    throw new ZhihuError(
      'RISK_CONTROL',
      `触发知乎安全验证（HTTP ${res.status}${Number.isFinite(errCode) && errCode ? `，错误码 ${errCode}` : ''}）：${msg}。请打开 ${riskRedirect} 或在${SETTINGS_ENTRY_HINT}完成人机验证后重试。`,
      { httpStatus: res.status, errCode: Number.isFinite(errCode) ? errCode : null, redirect: riskRedirect }
    )
  }
  if (res.status >= 300 && res.status < 400) {
    throw new ZhihuError('HTTP_ERROR', `知乎接口返回重定向（HTTP ${res.status}${locHeader ? ' -> ' + locHeader : ''}）`, { httpStatus: res.status, location: locHeader })
  }
  if (res.status >= 400) {
    throw new ZhihuError('HTTP_ERROR', `知乎接口异常（HTTP ${res.status}）${data?.error?.message ? '：' + data.error.message : ''}`, { httpStatus: res.status })
  }
  const emptyOk = res.status === 204 || (allowEmpty && !text.trim())
  if (!data && !emptyOk) {
    throw new ZhihuError('HTTP_ERROR', `知乎接口返回非 JSON 内容（HTTP ${res.status}）`, { httpStatus: res.status })
  }
  if (acc?.blocked && acc?.id) {
    setAccountBlocked(acc.id, null)
    acc.blocked = null
  }
  return data || {}
}

function extractAuthorMeta(authorObj) {
  if (!authorObj || typeof authorObj !== 'object') return {}
  const id = String(authorObj.id || '').trim()
  const urlToken = String(authorObj.url_token || '').trim()
  const isAnon = (!id && !urlToken) || id === '0' || (!urlToken && authorObj.name === '匿名用户')
  if (isAnon || !urlToken) return {}
  return { authorUrlToken: urlToken }
}

async function fetchArticleJson(pid, acc) {
  try {
    return await zhihuFetchJson(`${ORIGIN}/api/v4/articles/${pid}?include=content,voteup_count,comment_count,author,title,excerpt`, { account: acc })
  } catch (err) {
    if (isFatalZhihuError(err)) throw err
    return await zhihuFetchJson(`${ZHUANLAN}/api/articles/${pid}`, { account: acc })
  }
}

function isDisallowedShortLinkHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!h) return true
  if (h === 'localhost' || h === '::1' || h === '0.0.0.0' || h.endsWith('.local') || h.endsWith('.internal')) return true
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true
  const m172 = h.match(/^172\.(\d{1,3})\./)
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true
  if (/^(fc|fd|fe80)/i.test(h)) return true
  return false
}

function isAllowedShortLinkHost(hostname) {
  if (isDisallowedShortLinkHost(hostname)) return false
  const h = String(hostname || '').trim().toLowerCase()
  return /(^|\.)zhihu\.com$/i.test(h) || /(^|\.)zhihu\.app\.link$/i.test(h) || /^(t\.cn|url\.cn|dwz\.cn|bit\.ly|b23\.tv)$/i.test(h)
}

export async function resolveFinalUrl(inputUrl, account = null) {
  const cleaned = extractUrlFromText(inputUrl)
  if (!cleaned) throw new ZhihuError('BAD_INPUT', '请提供有效的知乎链接')
  let u
  try { u = new URL(cleaned) } catch { return { url: cleaned, isUrl: false } }
  if (!/^https?:$/.test(u.protocol)) throw new ZhihuError('BAD_INPUT', '仅支持 http/https 链接')
  if (isDisallowedShortLinkHost(u.hostname)) {
    throw new ZhihuError('BAD_INPUT', `拒绝访问内网或受限地址：${u.hostname}`)
  }
  // Follow short links (zhihu.app.link, /appview/, etc.)
  const needsExpand = (!/(^|\.)zhihu\.com$/.test(u.hostname) || u.pathname.startsWith('/appview/')) && isAllowedShortLinkHost(u.hostname)
  if (needsExpand) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 8000)
    try {
      let currentUrl = u.href
      for (let hop = 0; hop < 6; hop++) {
        const cur = new URL(currentUrl)
        if (!/^https?:$/.test(cur.protocol) || isDisallowedShortLinkHost(cur.hostname)) {
          throw new ZhihuError('BAD_INPUT', `短链重定向至受限地址：${cur.hostname}`)
        }
        const res = await fetch(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          signal: ctrl.signal,
          headers: { 'User-Agent': account?.userAgent || DEFAULT_UA },
        })
        await res.body?.cancel().catch(() => {})
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get('location')
          if (!loc) break
          const next = new URL(loc, currentUrl)
          if (!/^https?:$/.test(next.protocol) || isDisallowedShortLinkHost(next.hostname)) {
            throw new ZhihuError('BAD_INPUT', `短链重定向至受限地址：${next.hostname}`)
          }
          currentUrl = next.href
          continue
        }
        return { url: currentUrl, isUrl: true }
      }
      return { url: currentUrl, isUrl: true }
    } catch (err) {
      if (err instanceof ZhihuError) throw err
    } finally {
      clearTimeout(timer)
    }
  }
  return { url: u.href, isUrl: true }
}

export async function verifyAndSaveCookieString(rawCookie, label = '') {
  const cookies = parseCookieString(rawCookie)
  if (!cookies.z_c0) {
    throw new ZhihuError('BAD_COOKIE', 'Cookie 里缺少关键登录字段 z_c0，请确认复制完整。')
  }
  if (!cookies.d_c0) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 10000)
    try {
      const udidRes = await fetch(`${ORIGIN}/udid`, {
        method: 'POST',
        headers: { 'User-Agent': DEFAULT_UA, Referer: `${ORIGIN}/` },
        signal: ctrl.signal,
      })
      const sc = parseSetCookies(udidRes)
      await udidRes.body?.cancel().catch(() => {})
      if (sc.d_c0) cookies.d_c0 = sc.d_c0
    } catch { /* ignore */ } finally {
      clearTimeout(timer)
    }
  }
  const tempAcc = { id: 'tmp', name: 'tmp', userAgent: DEFAULT_UA, cookies }
  const me = await zhihuFetchJson(`${ORIGIN}/api/v4/me`, { account: tempAcc })
  const id = String(me.uid || me.id || me.url_token || randomUUID())
  const saved = upsertAccount({
    id,
    name: label || me.name || me.url_token || `知乎用户_${id.slice(-4)}`,
    urlToken: me.url_token || '',
    isVip: Boolean(me.vip_info?.is_vip),
    cookies,
    userAgent: DEFAULT_UA,
  })
  return {
    id: saved.id,
    name: saved.name,
    urlToken: saved.urlToken,
    isVip: saved.isVip,
    headline: me.headline || '',
  }
}

export async function checkActiveAccountHealth() {
  const acc = requireActiveAccount()
  const me = await zhihuFetchJson(`${ORIGIN}/api/v4/me`, { account: acc, allowBlocked: true })
  upsertAccount({
    id: acc.id,
    name: me.name || acc.name,
    urlToken: me.url_token || acc.urlToken,
    isVip: Boolean(me.vip_info?.is_vip),
    cookies: acc.cookies,
    userAgent: acc.userAgent,
  })
  return {
    id: acc.id,
    name: me.name || acc.name,
    urlToken: me.url_token || '',
    isVip: Boolean(me.vip_info?.is_vip),
    headline: me.headline || '',
  }
}

function hasNonEmptyPaidObj(obj) {
  if (!obj || typeof obj !== 'object') return false
  return Object.values(obj).some((val) => {
    if (val === undefined || val === null || val === false || val === 0) return false
    if (typeof val === 'string') return val.trim().length > 0
    if (Array.isArray(val)) return val.length > 0
    return true
  })
}

function isPaidTarget(t, row) {
  if (!t || typeof t !== 'object') return false
  if (row?.adjson || row?.type === 'feed_advert' || row?.promotion_extra || t.is_advert) return true
  if (t.is_paid === true || t.content_need_pay === true || t.has_column_sku === true) return true
  if (hasNonEmptyPaidObj(t.paid_info) || hasNonEmptyPaidObj(t.sku_info) || t.vip_info?.is_vip_content) return true
  if (t.label_info?.type === 'paid' || t.question?.question_type === 'paid') return true
  const url = String(t.url || '')
  if (/\/(?:xen|market|pub|km)\//i.test(url)) return true
  const badgeText = JSON.stringify(t.right_badge || t.label_info || '')
  if (/盐选|付费|会员专享|专栏购买/.test(badgeText)) return true
  return false
}

// ─── Feature 1: 主页推荐前 10 条非付费内容 ───
export async function fetchHomeFeed({ limit, fetchFull = true, maxChars } = {}) {
  const cfg = readSettings()
  limit = Number(limit) || cfg.homeLimit
  const itemMaxChars = Number(maxChars) || cfg.homeMaxChars
  const acc = requireActiveAccount()
  const targetCount = Math.max(1, Math.min(20, Number(limit) || 10))
  const collected = []
  const seen = new Set()
  let nextUrl = `${ORIGIN}/api/v3/feed/topstory/recommend?action=down&desktop=true&limit=20`
  let skippedPaidOrAd = 0

  for (let page = 0; page < 4 && collected.length < targetCount && nextUrl; page++) {
    if (page > 0) await jitterDelay(180, 350)
    const data = await zhihuFetchJson(nextUrl, { account: acc })
    const rows = Array.isArray(data?.data) ? data.data : []
    for (const row of rows) {
      const t = row?.target
      if (!t || !['answer', 'article'].includes(t.type)) {
        skippedPaidOrAd++
        continue
      }
      if (isPaidTarget(t, row)) {
        skippedPaidOrAd++
        continue
      }
      const id = String(t.id || '')
      if (!id || seen.has(`${t.type}:${id}`)) continue
      seen.add(`${t.type}:${id}`)

      const isAnswer = t.type === 'answer'
      const qid = isAnswer ? String(t.question?.id || '') : ''
      const webUrl = isAnswer && qid
        ? `${ORIGIN}/question/${qid}/answer/${id}`
        : (t.type === 'article' ? `${ZHUANLAN}/p/${id}` : String(t.url || ''))
      const title = isAnswer ? cleanHtml(t.question?.title || '', 200) : cleanHtml(t.title || '', 200)
      const includeImages = resolveImageMode(undefined, cfg) !== 'off'
      let rawHtml = t.content || t.excerpt || ''
      // topstory/recommend 接口已在 t.content 中返回完整 HTML，仅当 t.content 缺失时才补发单条请求，大幅减少请求次数防风控
      const needsFull = fetchFull && (!t.content || String(t.content).length < 120)

      if (needsFull && collected.length < targetCount) {
        try {
          await jitterDelay(650, 1300)
          if (isAnswer) {
            const full = await zhihuFetchJson(`${ORIGIN}/api/v4/answers/${id}?include=content,voteup_count,comment_count,author`, { account: acc })
            if (full?.content) rawHtml = full.content
          } else {
            const full = await fetchArticleJson(id, acc)
            if (full?.content) rawHtml = full.content
          }
        } catch (err) {
          if (err instanceof ZhihuError && ['RISK_CONTROL', 'LOGIN_REQUIRED', 'RATE_LIMITED'].includes(err.code)) throw err
        }
      }
      const parsedBody = extractHtmlWithImages(rawHtml, { maxLen: itemMaxChars, includeImages })

      const tCreated = Number(t.created_time || 0)
      collected.push({
        index: collected.length + 1,
        type: t.type,
        title,
        author: t.author?.name || '匿名用户',
        ...extractAuthorMeta(t.author),
        voteupCount: Number(t.voteup_count ?? t.voteupCount ?? 0),
        commentCount: Number(t.comment_count ?? 0),
        ...(tCreated > 0 ? { createdTime: new Date(tCreated * 1000).toISOString() } : {}),
        url: webUrl,
        content: parsedBody.text,
        ...buildImageFields(parsedBody.images, 8, parsedBody.totalImages),
      })
      if (collected.length >= targetCount) break
    }
    nextUrl = data?.paging?.is_end ? '' : normalizeZhihuApiUrl(data?.paging?.next || '')
  }

  return {
    account: acc.name,
    count: collected.length,
    skippedPaidOrAd,
    items: collected,
  }
}

// ─── Feature 2: 当前热榜前 N 题（每题若干高赞回答） ───
export async function fetchHotList({ topQuestions, answersPerQuestion, maxChars } = {}) {
  const cfg = readSettings()
  topQuestions = Number(topQuestions) || cfg.hotQuestions
  answersPerQuestion = Number(answersPerQuestion) || cfg.hotAnswersPerQuestion
  const ansMaxChars = Number(maxChars) || cfg.hotMaxChars
  const acc = requireActiveAccount()
  const qLimit = Math.max(1, Math.min(10, Math.trunc(Number(topQuestions) || 5)))
  const aLimit = Math.max(1, Math.min(5, Math.trunc(Number(answersPerQuestion) || 3)))
  const hotFetchLimit = Math.min(50, Math.max(25, qLimit * 2))

  const hotData = await zhihuFetchJson(`${ORIGIN}/api/v3/feed/topstory/hot-lists/total?limit=${hotFetchLimit}&desktop=true`, {
    account: acc,
    extraHeaders: { Referer: `${ORIGIN}/hot` },
  })
  const rawList = Array.isArray(hotData?.data) ? hotData.data : []
  const results = []

  for (let i = 0; i < rawList.length && results.length < qLimit; i++) {
    const entry = rawList[i]
    const target = entry?.target || {}
    if (entry?.type === 'hot_list_advert' || isPaidTarget(target, entry)) continue
    const qidMatch = String(target.url || '').match(/questions?\/(\d+)/)
    if (target.type && target.type !== 'question' && !qidMatch) continue
    const qid = String(qidMatch?.[1] || target.id || '')
    if (!qid) continue

    await jitterDelay(450, 900)
    const answers = []
    let answersError = ''
    try {
      const feedLimit = Math.min(20, Math.max(10, aLimit * 2))
      const feedUrl = `${ORIGIN}/api/v4/questions/${qid}/feeds?include=data[*].target.content,excerpt,voteup_count,comment_count,author,created_time&limit=${feedLimit}&offset=0`
      const ansData = await zhihuFetchJson(feedUrl, {
        account: acc,
        extraHeaders: { Referer: `${ORIGIN}/question/${qid}` },
      })
      const rows = Array.isArray(ansData?.data) ? ansData.data : []
      for (const row of rows) {
        const a = row?.target || row
        if (!a || a.type !== 'answer' || isPaidTarget(a, row)) continue
        const parsedBody = extractHtmlWithImages(a.content || a.excerpt || '', {
          maxLen: ansMaxChars,
          includeImages: resolveImageMode(undefined, cfg) !== 'off',
        })
        if (!parsedBody.text) continue
        const aidMatch = String(a.url || '').match(/answers?\/(\d+)/)
        const aid = String(aidMatch?.[1] || a.id || '')
        const aCreated = Number(a.created_time || 0)
        answers.push({
          answerId: aid,
          author: a.author?.name || '匿名用户',
          ...extractAuthorMeta(a.author),
          voteupCount: Number(a.voteup_count || 0),
          commentCount: Number(a.comment_count || 0),
          ...(aCreated > 0 ? { createdTime: new Date(aCreated * 1000).toISOString() } : {}),
          url: aid ? `${ORIGIN}/question/${qid}/answer/${aid}` : `${ORIGIN}/question/${qid}`,
          content: parsedBody.text,
          ...buildImageFields(parsedBody.images, 6, parsedBody.totalImages),
        })
        if (answers.length >= aLimit) break
      }
    } catch (err) {
      if (err instanceof ZhihuError && ['RISK_CONTROL', 'LOGIN_REQUIRED', 'RATE_LIMITED', 'NO_ACCOUNT'].includes(err.code)) {
        throw err
      }
      answersError = err?.message || '获取回答失败'
    }

    results.push({
      rank: results.length + 1,
      questionId: qid,
      title: cleanHtml(target.title || '', 200),
      heat: entry?.detail_text || '',
      questionExcerpt: cleanHtml(target.excerpt || '', 400),
      url: `${ORIGIN}/question/${qid}`,
      answerCountFetched: answers.length,
      ...(answersError ? { answersError } : {}),
      answers,
    })
  }

  return {
    account: acc.name,
    count: results.length,
    items: results,
  }
}

// ─── Feature 3: 判断收藏夹或盐选小说值不值得读 ───
export async function evaluateTarget(input, { yanxuanTrialMaxChars } = {}) {
  const cfg = readSettings()
  const trialMaxChars = Number(yanxuanTrialMaxChars) || cfg.yanxuanTrialMaxChars
  const acc = requireActiveAccount()
  const resolved = await resolveFinalUrl(input, acc)
  const raw = resolved.url

  // 3A. 收藏夹
  const colMatch = raw.match(/zhihu\.com\/collection\/(\d+)/i)
  if (colMatch) {
    const cid = colMatch[1]
    const meta = await zhihuFetchJson(`${ORIGIN}/api/v4/collections/${cid}`, { account: acc })
    await jitterDelay(140, 260)
    const itemsRes = await zhihuFetchJson(`${ORIGIN}/api/v4/collections/${cid}/items?offset=0&limit=20`, { account: acc })
    const rows = Array.isArray(itemsRes?.data) ? itemsRes.data : []
    const samples = []
    let paidCount = 0
    let totalVotes = 0
    for (const row of rows) {
      const c = row?.content || row?.target || row
      if (!c) continue
      if (isPaidTarget(c, row)) paidCount++
      const votes = Number(c.voteup_count || 0)
      totalVotes += votes
      if (samples.length < 12) {
        samples.push({
          type: c.type || 'unknown',
          title: cleanHtml(c.question?.title || c.title || '', 150),
          author: c.author?.name || '',
          ...extractAuthorMeta(c.author),
          voteupCount: votes,
          isPaid: isPaidTarget(c, row),
          excerpt: cleanHtml(c.excerpt || c.content || '', 1500),
          url: c.url || '',
        })
      }
    }
    const cInfo = meta?.collection || meta
    return {
      kind: 'collection',
      id: cid,
      url: `${ORIGIN}/collection/${cid}`,
      title: cleanHtml(cInfo?.title || '', 150),
      description: cleanHtml(cInfo?.description || '', 500),
      creator: cInfo?.creator?.name || '',
      followerCount: Number(cInfo?.follower_count || 0),
      itemCount: Number(cInfo?.item_count || rows.length),
      sampledCount: rows.length,
      paidInSample: paidCount,
      avgVotesInSample: rows.length ? Math.round(totalVotes / rows.length) : 0,
      samples,
    }
  }

  // 3B. 普通专栏
  const columnMatch = raw.match(/zhihu\.com\/column\/([A-Za-z0-9_-]+)/i)
  if (columnMatch) {
    const slug = columnMatch[1]
    const colInc = encodeURIComponent('intro,followers,articles_count,voteup_count,items_count,updated')
    const meta = await zhihuFetchJson(`${ORIGIN}/api/v4/columns/${slug}?include=${colInc}`, { account: acc })
    await jitterDelay(140, 260)
    const itemsRes = await zhihuFetchJson(`${ORIGIN}/api/v4/columns/${slug}/items?limit=15&offset=0`, { account: acc })
    const samples = (itemsRes?.data || []).slice(0, 12).map((c) => ({
      type: c.type || 'article',
      title: cleanHtml(c.title || c.question?.title || '', 150),
      voteupCount: Number(c.voteup_count || 0),
      excerpt: cleanHtml(c.excerpt || c.content || '', 1500),
      url: c.url || '',
    }))
    return {
      kind: 'column',
      id: slug,
      url: `${ORIGIN}/column/${slug}`,
      title: cleanHtml(meta?.title || '', 150),
      description: cleanHtml(meta?.description || meta?.intro || '', 600),
      author: meta?.author?.name || '',
      followers: Number(meta?.followers ?? 0),
      articlesCount: Number(meta?.articles_count ?? meta?.items_count ?? 0),
      voteupCount: Number(meta?.voteup_count ?? 0),
      samples,
    }
  }

  // 3C. 回答或文章形式的盐选小说/故事链接（纯走 v4 签名 API，彻底摒弃易触发 S6E3V1 风控的 HTML 直连抓取）
  const ansMatch = raw.match(/(?:question\/\d+\/)?answer\/(\d+)/i)
  if (ansMatch) {
    const aid = ansMatch[1]
    const a = await zhihuFetchJson(
      `${ORIGIN}/api/v4/answers/${aid}?include=content,excerpt,paid_info,label_info,voteup_count,comment_count,author,question.title,question.detail`,
      { account: acc }
    )
    let topComments = []
    if (Number(a.comment_count || 0) > 0) {
      await jitterDelay(500, 950)
      topComments = await fetchTopComments('answers', aid, acc, { limit: 9, maxChars: 500 })
    }
    const rawHtml = a.content || a.excerpt || ''
    const parsedTrial = extractHtmlWithImages(rawHtml, {
      maxLen: trialMaxChars,
      includeImages: resolveImageMode(undefined, cfg) !== 'off',
    })
    const trialContent = parsedTrial.text
    const isPaid = isPaidTarget(a) || /使用 App 查看完整内容|该付费内容的完整版|盐选专栏/.test(trialContent)
    return {
      kind: isPaid ? 'salt_answer' : 'answer_evaluation',
      id: aid,
      url: a.question?.id ? `${ORIGIN}/question/${a.question.id}/answer/${aid}` : raw,
      questionTitle: cleanHtml(a.question?.title || '', 200),
      questionDetail: cleanHtml(a.question?.detail || '', 1000, { preserveLinks: true }),
      author: a.author?.name || '匿名用户',
      ...extractAuthorMeta(a.author),
      authorHeadline: a.author?.headline || '',
      voteupCount: Number(a.voteup_count || 0),
      commentCount: Number(a.comment_count || 0),
      isPaid,
      trialCharLength: trialContent.length,
      trialContent,
      ...buildImageFields(parsedTrial.images, 8, parsedTrial.totalImages),
      topComments,
    }
  }

  const artMatch = raw.match(/\/p\/(\d+)/i)
  if (artMatch) {
    const pid = artMatch[1]
    const a = await fetchArticleJson(pid, acc)
    let topComments = []
    if (Number(a.comment_count || 0) > 0) {
      await jitterDelay(500, 950)
      topComments = await fetchTopComments('articles', pid, acc, { limit: 9, maxChars: 500 })
    }
    const parsedTrial = extractHtmlWithImages(a.content || a.excerpt || '', {
      maxLen: trialMaxChars,
      includeImages: resolveImageMode(undefined, cfg) !== 'off',
    })
    const trialContent = parsedTrial.text
    const isPaid = isPaidTarget(a) || /使用 App 查看完整内容|该付费内容的完整版|盐选专栏/.test(trialContent)
    return {
      kind: isPaid ? 'salt_article' : 'article_evaluation',
      id: pid,
      url: `${ZHUANLAN}/p/${pid}`,
      title: cleanHtml(a.title || '', 200),
      author: a.author?.name || '匿名用户',
      ...extractAuthorMeta(a.author),
      voteupCount: Number(a.voteup_count || 0),
      commentCount: Number(a.comment_count || 0),
      isPaid,
      trialCharLength: trialContent.length,
      trialContent,
      ...buildImageFields(parsedTrial.images, 8, parsedTrial.totalImages),
      topComments,
    }
  }

  // 3D. 盐言故事 / 付费专栏 / 故事名关键词（纯走签名 JSON 接口，不走 HTML 裸抓，也不绕付费墙）
  if (isSoiaShareUrl(raw)) {
    throw new ZhihuError(
      'UNSUPPORTED_URL',
      'soia.zhihu.com/km_paid_content/share 是盐言故事 App 唤起空壳链，只含内部令牌 mst，不含故事 ID 或正文。请改传故事名/作者名（可先用 zhihu_search 的 type="salt" 搜出链接），或传入带数字 ID 的 /market/paid_column/.../section/... 链接。'
    )
  }

  let titleQuery = ''
  let pageSummary = null
  const trimmedInput = String(input || '').trim()
  const parsedSalt = parseSaltColumnUrl(raw)
  let skuId = parsedSalt?.skuId || (/^\d+$/.test(trimmedInput) ? trimmedInput : '')
  let sectionId = parsedSalt?.sectionId || ''

  if (!skuId && !resolved.isUrl) {
    titleQuery = trimmedInput
    try {
      const saltRes = await zhihuFetchJson(`${ORIGIN}/api/v4/search_v3?t=km_general&q=${encodeURIComponent(titleQuery)}&offset=0&limit=5`, { account: acc })
      const saltHits = (saltRes?.data || []).map((row) => formatSearchSaltItem(row?.object)).filter(Boolean)
      const lowerTitle = titleQuery.toLowerCase()
      const matched = saltHits.find((it) => it.title.toLowerCase() === lowerTitle) || saltHits[0]
      if (matched) {
        skuId = matched.skuId || ''
        sectionId = matched.sectionId || ''
        pageSummary = {
          finalUrl: matched.url || '',
          skuId,
          sectionId,
          skuTitle: matched.title || matched.fromWork || titleQuery,
          author: matched.author || '',
          finishLabel: matched.finishLabel || '',
          tags: matched.tags || [],
          excerpt: matched.excerpt || '',
          publishTime: matched.publishTime || '',
        }
        if (matched.title) titleQuery = matched.title
      }
    } catch (err) {
      if (isFatalZhihuError(err)) throw err
    }
  } else if (!skuId && resolved.isUrl) {
    const qMatch = raw.match(/\/question\/(\d+)/i)
    if (qMatch) return readZhihuUrl(raw, { maxChars: trialMaxChars })
    titleQuery = raw
  }

  if (skuId) {
    const isBareNumericSku = !resolved.isUrl && /^\d+$/.test(trimmedInput)
    if (!pageSummary) pageSummary = { finalUrl: isBareNumericSku ? `${ORIGIN}/market/paid_column/${skuId}` : raw, skuId, sectionId }
    try {
      if (pageSummary.excerpt) await jitterDelay(200, 400)
      const catInfo = await fetchSaltCatalog(skuId, acc)
      if (catInfo) {
        pageSummary.chapterCount = catInfo.totalCount
        pageSummary.chapters = catInfo.chapters
        if (!pageSummary.skuTitle && catInfo.title) pageSummary.skuTitle = catInfo.title
        if (!sectionId && catInfo.firstSectionId) {
          sectionId = catInfo.firstSectionId
          pageSummary.sectionId = sectionId
          if (isBareNumericSku) pageSummary.finalUrl = `${ORIGIN}/market/paid_column/${skuId}/section/${sectionId}`
        }
        if (catInfo.wordCount) pageSummary.wordCount = catInfo.wordCount
        if (catInfo.likeCount) pageSummary.likeCount = catInfo.likeCount
        if (catInfo.commentCount) pageSummary.commentCount = catInfo.commentCount
        if (catInfo.progress) pageSummary.progress = catInfo.progress
        if (catInfo.title && !titleQuery) titleQuery = catInfo.title
      } else if (isBareNumericSku) {
        throw new ZhihuError('NOT_FOUND', `未找到 skuId=${skuId} 对应的盐言作品（纯数字 ID 不会再盲搜关键词以免串台；如传入的是回答/文章/问题 ID，请改传完整链接）。`)
      }
    } catch (err) {
      if (isFatalZhihuError(err) || err?.code === 'NOT_FOUND') throw err
      if (isBareNumericSku) {
        throw new ZhihuError('NOT_FOUND', `未找到 skuId=${skuId} 对应的盐言作品（${err?.message || '目录请求失败'}；纯数字 ID 不会再盲搜关键词以免串台）。`)
      }
    }

    // 纯数字 skuId 或直传 paid_column URL 时，拿到标题后再按严格 skuId 匹配补齐作者/标签/开头摘要
    if (pageSummary && !pageSummary.excerpt && titleQuery && !/^https?:\/\//i.test(titleQuery)) {
      try {
        await jitterDelay(200, 380)
        const saltRes = await zhihuFetchJson(`${ORIGIN}/api/v4/search_v3?t=km_general&q=${encodeURIComponent(titleQuery)}&offset=0&limit=5`, { account: acc })
        const saltHits = (saltRes?.data || []).map((row) => formatSearchSaltItem(row?.object)).filter(Boolean)
        const exactHit = saltHits.find((it) => it.skuId === skuId)
        if (exactHit) {
          if (exactHit.url && (!pageSummary.finalUrl || !/\/section\/\d+/i.test(pageSummary.finalUrl))) {
            pageSummary.finalUrl = exactHit.url
          }
          if (!pageSummary.author && exactHit.author) pageSummary.author = exactHit.author
          if (!pageSummary.finishLabel && exactHit.finishLabel) pageSummary.finishLabel = exactHit.finishLabel
          if (!pageSummary.tags?.length && exactHit.tags?.length) pageSummary.tags = exactHit.tags
          if (exactHit.excerpt) pageSummary.excerpt = exactHit.excerpt
          if (!pageSummary.publishTime && exactHit.publishTime) pageSummary.publishTime = exactHit.publishTime
        }
      } catch (err) {
        if (isFatalZhihuError(err)) throw err
      }
    }
  }

  let sectionComments = []
  if (sectionId) {
    await jitterDelay(220, 420)
    sectionComments = await fetchTopComments('paid_column_section_manuscripts', sectionId, acc, { limit: 8, maxChars: 600 })
  }

  const reviews = []
  if (titleQuery) {
    try {
      if (pageSummary) await jitterDelay(500, 900)
      const q = encodeURIComponent(`${titleQuery} 盐选`)
      const searchRes = await zhihuFetchJson(`${ORIGIN}/api/v4/search_v3?t=general&q=${q}&offset=0&limit=10`, { account: acc })
      for (const row of searchRes?.data || []) {
        const obj = row?.object
        if (!obj) continue
        const snippet = cleanHtml(obj.content || obj.excerpt || '', Math.min(3000, trialMaxChars))
        if (!snippet) continue
        reviews.push({
          type: obj.type || row.type,
          id: String(obj.id || ''),
          title: cleanHtml(obj.question?.name || obj.question?.title || obj.title || '', 140),
          author: obj.author?.name || '',
          ...extractAuthorMeta(obj.author),
          voteupCount: Number(obj.voteup_count || 0),
          commentCount: Number(obj.comment_count || 0),
          snippet,
          url: obj.question?.id && obj.id ? `${ORIGIN}/question/${obj.question.id}/answer/${obj.id}` : (obj.url || ''),
        })
        if (reviews.length >= 8) break
      }
    } catch (err) {
      if (isFatalZhihuError(err)) throw err
    }
  }

  return {
    kind: 'salt_or_work',
    query: titleQuery || input,
    url: pageSummary?.finalUrl || (resolved.isUrl ? raw : ''),
    metadata: pageSummary,
    ...(sectionComments.length ? { topComments: sectionComments } : {}),
    communityReviews: reviews,
  }
}

async function attachReadUrlImages(images, imageMode, cfg, offset, { compact = false } = {}) {
  if (imageMode === 'off' || !Array.isArray(images) || images.length === 0) return {}
  const base = {
    imageMode,
    imageCount: images.length,
    images: images.slice(0, compact ? 12 : 300),
    ...(compact && images.length > 12 ? { imagesTruncated: true } : {}),
  }
  if (imageMode === 'auto' && !offset) {
    try {
      const dl = await downloadZhihuImages(images, { maxCount: cfg.maxImagesPerItem })
      const okItems = dl.items.filter((x) => x.ok)
      return {
        ...base,
        downloadedImages: okItems,
        ...(compact ? {} : {
          imageHint: okItems.length
            ? `已自动下载前 ${okItems.length} 张正文图片到本机临时缓存，可直接调用 read_image 查看对应 localPath。`
            : '正文含图片，但自动下载未成功，可按需用 zhihu_download_images 重试。',
        }),
      }
    } catch {
      return {
        ...base,
        ...(compact ? {} : {
          imageHint: '正文含图片，可按需调用 zhihu_download_images 下载后用 read_image 查看。',
        }),
      }
    }
  }
  return {
    ...base,
    ...(compact ? {} : {
      imageHint: `正文包含 ${images.length} 张配图（位置已标为 [图N]）。如需查看具体图片内容，请调用 zhihu_download_images 下载对应 url 后用 read_image 查看。`,
    }),
  }
}

// ─── Feature 4: 手动总结指定回答/文章/问题/想法链接 ───
export async function readZhihuUrl(input, { offset = 0, maxChars, withImages, compact = false } = {}) {
  const cfg = readSettings()
  maxChars = Number(maxChars) || cfg.readUrlMaxChars
  const imageMode = resolveImageMode(withImages, cfg)
  const includeImages = imageMode !== 'off'
  const acc = requireActiveAccount()
  const resolved = await resolveFinalUrl(input, acc)
  if (!resolved.isUrl) {
    throw new ZhihuError('BAD_INPUT', '请提供一个完整的知乎链接（如回答、专栏文章、问题、想法或收藏夹链接）')
  }
  const raw = resolved.url

  if (isSoiaShareUrl(raw)) {
    throw new ZhihuError(
      'UNSUPPORTED_URL',
      'soia.zhihu.com/km_paid_content/share 是盐言故事 App 唤起空壳链，只含内部令牌 mst，不含故事 ID 或正文。请改传故事名/作者名（可先用 zhihu_search 的 type="salt" 搜出链接），或传入带数字 ID 的 /market/paid_column/.../section/... 链接。'
    )
  }

  if (/zhihu\.com\/(?:collection|column|paid_column|remix\/well|xen|market|pub)\//i.test(raw)) {
    return evaluateTarget(raw)
  }

  // Answer: /question/123/answer/456 or /answer/456
  const ansMatch = raw.match(/(?:question\/\d+\/)?answer\/(\d+)/i)
  if (ansMatch) {
    const aid = ansMatch[1]
    const includeFields = compact
      ? 'content,voteup_count,comment_count,author,created_time,question.title'
      : 'content,voteup_count,comment_count,author,created_time,question.title,question.detail'
    const a = await zhihuFetchJson(`${ORIGIN}/api/v4/answers/${aid}?include=${includeFields}`, { account: acc })
    let comments = []
    if (!compact && Number(a.comment_count || 0) > 0 && !offset) {
      await jitterDelay(120, 240)
      comments = await fetchTopComments('answers', aid, acc, { limit: 6, maxChars: 400 })
    }
    const parsed = extractHtmlWithImages(a.content || '', { maxLen: 0, includeImages, maxImages: compact ? 12 : 300 })
    const sliced = sliceText(parsed.text, { offset, maxChars })
    const imgExtra = await attachReadUrlImages(parsed.images, imageMode, cfg, offset, { compact })
    const aCreated = Number(a.created_time || 0)
    const qDetail = compact ? '' : cleanHtml(a.question?.detail || '', 1500, { preserveLinks: true })
    return {
      kind: 'answer',
      id: aid,
      ...(a.question?.id ? { questionId: String(a.question.id) } : {}),
      url: a.question?.id ? `${ORIGIN}/question/${a.question.id}/answer/${aid}` : raw,
      questionTitle: cleanHtml(a.question?.title || '', 200),
      ...(qDetail ? { questionDetail: qDetail } : {}),
      author: a.author?.name || '匿名用户',
      ...extractAuthorMeta(a.author),
      ...(!compact && a.author?.headline ? { authorHeadline: a.author.headline } : {}),
      voteupCount: Number(a.voteup_count || 0),
      commentCount: Number(a.comment_count || 0),
      ...(aCreated > 0 ? { createdTime: new Date(aCreated * 1000).toISOString() } : {}),
      ...sliced,
      ...imgExtra,
      topComments: comments,
    }
  }

  // Article: zhuanlan.zhihu.com/p/123 or zhihu.com/p/123
  const artMatch = raw.match(/\/p\/(\d+)/i)
  if (artMatch) {
    const pid = artMatch[1]
    const a = await fetchArticleJson(pid, acc)
    let comments = []
    if (!compact && Number(a.comment_count || 0) > 0 && !offset) {
      await jitterDelay(500, 900)
      comments = await fetchTopComments('articles', pid, acc, { limit: 6, maxChars: 400 })
    }
    const parsed = extractHtmlWithImages(a.content || '', { maxLen: 0, includeImages, maxImages: compact ? 12 : 300 })
    const sliced = sliceText(parsed.text, { offset, maxChars })
    const imgExtra = await attachReadUrlImages(parsed.images, imageMode, cfg, offset, { compact })
    const pCreated = Number(a.created || a.created_time || 0)
    return {
      kind: 'article',
      id: pid,
      url: `${ZHUANLAN}/p/${pid}`,
      title: cleanHtml(a.title || '', 200),
      author: a.author?.name || '',
      ...extractAuthorMeta(a.author),
      voteupCount: Number(a.voteup_count || 0),
      commentCount: Number(a.comment_count || 0),
      ...(pCreated > 0 ? { createdTime: new Date(pCreated * 1000).toISOString() } : {}),
      ...sliced,
      ...imgExtra,
      topComments: comments,
    }
  }

  // Question: /question/123
  const qMatch = raw.match(/\/question\/(\d+)/i)
  if (qMatch) {
    const qid = qMatch[1]
    const q = await zhihuFetchJson(`${ORIGIN}/api/v4/questions/${qid}?include=detail,answer_count,follower_count`, { account: acc })
    await jitterDelay(140, 260)
    const f = await zhihuFetchJson(`${ORIGIN}/api/v4/questions/${qid}/feeds?include=data[*].target.content,excerpt,voteup_count,author&limit=6&offset=0`, { account: acc })
    const parsedDetail = compact ? { text: '', images: [], totalImages: 0 } : extractHtmlWithImages(q.detail || '', { maxLen: 2000, includeImages })
    const answers = []
    for (const row of f?.data || []) {
      const a = row?.target || row
      if (!a || a.type !== 'answer' || isPaidTarget(a, row)) continue
      const parsedAns = extractHtmlWithImages(a.content || a.excerpt || '', { maxLen: compact ? Math.min(maxChars, 3000) : 10000, includeImages })
      const aCreated = Number(a.created_time || 0)
      answers.push({
        answerId: String(a.id || ''),
        author: a.author?.name || '匿名用户',
        ...extractAuthorMeta(a.author),
        voteupCount: Number(a.voteup_count || 0),
        ...(aCreated > 0 ? { createdTime: new Date(aCreated * 1000).toISOString() } : {}),
        content: parsedAns.text,
        ...buildImageFields(parsedAns.images, 6, parsedAns.totalImages),
        url: `${ORIGIN}/question/${qid}/answer/${a.id}`,
      })
      if (answers.length >= 5) break
    }
    return {
      kind: 'question',
      id: qid,
      url: `${ORIGIN}/question/${qid}`,
      title: cleanHtml(q.title || '', 200),
      detail: parsedDetail.text,
      ...buildImageFields(parsedDetail.images, 6, parsedDetail.totalImages),
      answerCount: Number(q.answer_count || 0),
      answers,
    }
  }

  // Pin: /pin/123
  const pinMatch = raw.match(/\/pin\/(\d+)/i)
  if (pinMatch) {
    const pid = pinMatch[1]
    const p = await zhihuFetchJson(`${ORIGIN}/api/v4/pins/${pid}`, { account: acc })
    const parsed = extractHtmlWithImages(p.content_html || p.content?.map((x) => x.content).join('\n') || '', { maxLen: 0, includeImages, maxImages: compact ? 12 : 300 })
    const pinImages = includeImages ? (parsed.images.length ? parsed.images : extractPinImages(p)) : []
    const sliced = sliceText(parsed.text, { offset, maxChars })
    const imgExtra = await attachReadUrlImages(pinImages, imageMode, cfg, offset, { compact })
    const pinCreated = Number(p.created || p.created_time || 0)
    return {
      kind: 'pin',
      id: pid,
      url: `${ORIGIN}/pin/${pid}`,
      author: p.author?.name || '',
      ...extractAuthorMeta(p.author),
      likeCount: Number(p.like_count || 0),
      ...(pinCreated > 0 ? { createdTime: new Date(pinCreated * 1000).toISOString() } : {}),
      ...sliced,
      ...imgExtra,
    }
  }

  // People / Org profile URL fallback: /people/{urlToken} or /org/{urlToken}
  const peopleMatch = raw.match(/\/(?:people|org)\/([A-Za-z0-9_-]+)/i)
  if (peopleMatch) {
    const token = peopleMatch[1]
    const p = await zhihuFetchJson(`${ORIGIN}/api/v4/members/${token}?include=allow_message,is_followed,is_following,is_org,is_blocking,employments,answer_count,follower_count,articles_count,gender,badge[?(type=best_answerer)].topics`, { account: acc })
    return {
      kind: 'member',
      id: String(p.id || ''),
      urlToken: p.url_token || token,
      name: p.name || token,
      isOrg: Boolean(p.is_org),
      headline: cleanHtml(p.headline || '', 300),
      description: cleanHtml(p.description || '', 1000),
      answerCount: Number(p.answer_count || 0),
      articlesCount: Number(p.articles_count || 0),
      followerCount: Number(p.follower_count || 0),
      url: `${ORIGIN}/${p.is_org ? 'org' : 'people'}/${p.url_token || token}`,
    }
  }

  throw new ZhihuError('UNSUPPORTED_URL', `暂不支持直接解析此知乎链接格式（已禁用易触发 403 风控的 HTML 裸抓）：${raw}。请传入回答(/answer/)、文章(/p/)、问题(/question/)、想法(/pin/)、收藏夹(/collection/)或专栏(/column/)链接。`)
}

export async function readZhihuBatch(inputs, { maxChars = 3000, withImages, compact = true } = {}) {
  requireActiveAccount()
  const rawList = (Array.isArray(inputs) ? inputs : [inputs])
    .map((u) => String(u || '').trim())
    .filter(Boolean)
  const deduped = []
  const seen = new Set()
  for (const u of rawList) {
    const norm = extractUrlFromText(u) || u
    if (seen.has(norm)) continue
    seen.add(norm)
    deduped.push(u)
  }
  if (!deduped.length) {
    throw new ZhihuError('BAD_INPUT', '请提供至少一个知乎链接（urls 数组）')
  }
  const MAX_BATCH = 6
  const selected = deduped.slice(0, MAX_BATCH)
  const truncatedCount = Math.max(0, deduped.length - selected.length)
  const perItemMaxChars = Math.max(200, Math.min(20000, Math.trunc(Number(maxChars) || 3000)))
  const items = []
  const seenQids = new Set()
  let abortedInfo = null

  for (let i = 0; i < selected.length; i++) {
    if (i > 0) await jitterDelay(600, 1100)
    const entry = selected[i]
    try {
      const res = await readZhihuUrl(entry, {
        offset: 0,
        maxChars: perItemMaxChars,
        withImages,
        compact: Boolean(compact),
      })
      const qid = res.kind === 'answer' ? String(res.questionId || '') : ''
      const repeatQuestion = Boolean(qid && seenQids.has(qid))
      if (qid) seenQids.add(qid)
      items.push({
        ok: true,
        input: entry,
        ...res,
        ...(repeatQuestion ? { repeatQuestion: true } : {}),
      })
    } catch (err) {
      if (isFatalZhihuError(err)) {
        if (items.length === 0) throw err
        abortedInfo = {
          aborted: true,
          abortErrorCode: err.code,
          abortError: err.message,
          ...(err.detail?.redirect ? { riskUrl: err.detail.redirect } : {}),
          skipped: selected.length - i,
        }
        break
      }
      items.push({
        ok: false,
        input: entry,
        errorCode: err?.code || 'ERROR',
        error: err?.message || String(err),
      })
    }
  }

  return {
    kind: 'batch',
    compact: Boolean(compact),
    maxChars: perItemMaxChars,
    count: items.length,
    succeeded: items.filter((x) => x.ok).length,
    failed: items.filter((x) => !x.ok).length,
    ...(truncatedCount ? { truncatedCount } : {}),
    ...(abortedInfo || {}),
    items,
  }
}

// ─── Feature 5: 读取任意回答/文章/想法/问题的评论区（含热评与子回复） ───
const ROOT_COMMENT_PAGE_SIZE = 9
const CHILD_COMMENT_PAGE_SIZE = 20

export function parseZhihuTarget(input, explicitType = '') {
  const raw = String(input || '').trim()
  if (!raw) throw new ZhihuError('BAD_INPUT', '请提供知乎链接或内容 ID')
  const cmtMatch = raw.match(/\/comments?\/(\d+)/i)
  if (cmtMatch) return { type: 'comment', plural: 'comments', id: cmtMatch[1] }
  const ansMatch = raw.match(/(?:question\/\d+\/)?answer\/(\d+)/i)
  if (ansMatch) return { type: 'answer', plural: 'answers', id: ansMatch[1] }
  const artMatch = raw.match(/\/p\/(\d+)/i)
  if (artMatch) return { type: 'article', plural: 'articles', id: artMatch[1] }
  const pinMatch = raw.match(/\/pin\/(\d+)/i)
  if (pinMatch) return { type: 'pin', plural: 'pins', id: pinMatch[1] }
  const qMatch = raw.match(/\/question\/(\d+)/i)
  if (qMatch) return { type: 'question', plural: 'questions', id: qMatch[1] }
  const saltSecMatch = raw.match(/(?:paid_column\/\d+\/)?section\/(\d+)/i)
  if (saltSecMatch) return { type: 'salt_section', plural: 'paid_column_section_manuscripts', id: saltSecMatch[1] }
  const idOnly = raw.match(/^(\d+)$/)
  if (idOnly) {
    if (explicitType === 'salt_section') {
      return { type: 'salt_section', plural: 'paid_column_section_manuscripts', id: idOnly[1] }
    }
    const t = ['article', 'pin', 'question', 'comment'].includes(explicitType) ? explicitType : 'answer'
    return { type: t, plural: `${t}s`, id: idOnly[1] }
  }
  throw new ZhihuError('BAD_INPUT', `无法从输入中识别知乎内容类型与 ID：${raw}`)
}

function extractCommentIp(c) {
  if (c?.address_text) return String(c.address_text)
  if (Array.isArray(c?.comment_tag)) {
    const ipTag = c.comment_tag.find((t) => t?.type === 'ip_info' && t?.text)
    if (ipTag?.text) return String(ipTag.text)
  }
  return ''
}

function isCommentAuthor(c) {
  if (c?.is_author === true) return true
  if (Array.isArray(c?.author_tag)) {
    return c.author_tag.some((t) => t?.type === 'author' || t?.text === '作者')
  }
  return false
}

function formatChildComment(c, { includeImages, maxLen = 1500, maxImages = 6 } = {}) {
  const parsed = extractHtmlWithImages(c?.content || '', { maxLen, includeImages, maxImages })
  const authorObj = c?.author?.member || c?.author
  const replyToAuthor = c?.reply_to_author?.member?.name || c?.reply_to_author?.name || ''
  const likeCount = Number(c?.like_count ?? c?.vote_count ?? 0)
  const createdTime = c?.created_time ? new Date(c.created_time * 1000).toISOString() : ''
  const ipInfo = extractCommentIp(c)
  const isAuthor = isCommentAuthor(c)
  return {
    id: String(c?.id || ''),
    author: authorObj?.name || '匿名用户',
    ...extractAuthorMeta(authorObj),
    ...(isAuthor ? { isAuthor: true } : {}),
    ...(replyToAuthor ? { replyToAuthor } : {}),
    ...(likeCount ? { likeCount } : {}),
    ...(createdTime ? { createdTime } : {}),
    ...(ipInfo ? { ipInfo } : {}),
    content: parsed.text,
    ...buildImageFields(parsed.images, maxImages, parsed.totalImages),
  }
}

async function fetchRootCommentsRaw({ plural, id, sortOrder = 'normal', limit = ROOT_COMMENT_PAGE_SIZE, offset = '', account }) {
  const rawOffset = String(offset ?? '').trim()
  const v5Offset = !rawOffset || rawOffset === '0' ? '' : encodeURIComponent(rawOffset)
  const v5Url = `${ORIGIN}/api/v4/comment_v5/${plural}/${id}/root_comment?order_by=${sortOrder === 'ts' ? 'ts' : 'score'}&limit=${limit}&offset=${v5Offset}`
  try {
    const data = await zhihuFetchJson(v5Url, { account })
    return { data, source: 'v5' }
  } catch (err) {
    if (isFatalZhihuError(err) || plural === 'paid_column_section_manuscripts') {
      throw err
    }
    const v4Offset = /^\d+$/.test(rawOffset) ? Math.max(0, Math.trunc(Number(rawOffset))) : 0
    const v4Url = `${ORIGIN}/api/v4/${plural}/${id}/root_comments?order=${sortOrder}&limit=${limit}&offset=${v4Offset}`
    const data = await zhihuFetchJson(v4Url, { account })
    return { data, source: 'v4' }
  }
}

async function fetchTopComments(plural, id, account, { limit = 6, maxChars = 400 } = {}) {
  try {
    const safeLimit = Math.max(1, Math.min(ROOT_COMMENT_PAGE_SIZE, Math.trunc(Number(limit) || 6)))
    const includeImages = resolveImageMode(undefined, readSettings()) !== 'off'
    const { data } = await fetchRootCommentsRaw({
      plural,
      id,
      sortOrder: 'normal',
      limit: safeLimit,
      offset: '',
      account,
    })
    return (Array.isArray(data?.data) ? data.data : []).slice(0, safeLimit).map((c) => {
      const parsed = extractHtmlWithImages(c.content || '', { maxLen: maxChars, includeImages, maxImages: 6 })
      const replyCount = Number(c.child_comment_count ?? c.reply_comment_count ?? 0)
      const likeCount = Number(c.like_count ?? c.vote_count ?? 0)
      const createdTime = c.created_time ? new Date(c.created_time * 1000).toISOString() : ''
      const ipInfo = extractCommentIp(c)
      const authorObj = c.author?.member || c.author
      return {
        id: String(c.id || ''),
        author: authorObj?.name || '匿名用户',
        ...extractAuthorMeta(authorObj),
        ...(likeCount ? { likeCount } : {}),
        ...(replyCount ? { replyCount, hasMoreReplies: true } : {}),
        ...(createdTime ? { createdTime } : {}),
        ...(ipInfo ? { ipInfo } : {}),
        content: parsed.text,
        ...buildImageFields(parsed.images, 6, parsed.totalImages),
      }
    })
  } catch (err) {
    if (isFatalZhihuError(err)) throw err
    return []
  }
}

async function fetchChildCommentsRaw({ commentId, sortOrder = 'ts', limit = CHILD_COMMENT_PAGE_SIZE, offset = '', account }) {
  const rawOffset = String(offset ?? '').trim()
  const v5Offset = !rawOffset || rawOffset === '0' ? '' : encodeURIComponent(rawOffset)
  const orderBy = sortOrder === 'normal' || sortOrder === 'score' ? 'score' : 'ts'
  const v5Url = `${ORIGIN}/api/v4/comment_v5/comment/${commentId}/child_comment?order_by=${orderBy}&limit=${limit}&offset=${v5Offset}`
  try {
    const data = await zhihuFetchJson(v5Url, { account })
    return { data, source: 'v5', orderBy }
  } catch (err) {
    if (err instanceof ZhihuError && ['RISK_CONTROL', 'LOGIN_REQUIRED', 'RATE_LIMITED'].includes(err.code)) {
      throw err
    }
    if (orderBy !== 'ts') {
      const fallbackUrl = `${ORIGIN}/api/v4/comment_v5/comment/${commentId}/child_comment?order_by=ts&limit=${limit}&offset=${v5Offset}`
      const data = await zhihuFetchJson(fallbackUrl, { account })
      return { data, source: 'v5', orderBy: 'ts' }
    }
    throw err
  }
}

export async function fetchComments(input, { type = '', order = '', offset = '', onlyAuthor = false, keyword = '', maxPages } = {}) {
  const acc = requireActiveAccount()
  const includeImages = resolveImageMode(undefined, readSettings()) !== 'off'
  const target = parseZhihuTarget(input, type)

  if (target.type === 'comment') {
    const rawOrd = String(order || '').trim().toLowerCase()
    const sortOrder = (rawOrd === 'normal' || rawOrd === 'score') ? 'normal' : 'ts'
    const { data, orderBy } = await fetchChildCommentsRaw({
      commentId: target.id,
      sortOrder,
      limit: CHILD_COMMENT_PAGE_SIZE,
      offset,
      account: acc,
    })

    const rootRaw = data?.root
    let rootComment = null
    if (rootRaw) {
      const isChildFirstPage = !String(offset ?? '').trim() || String(offset ?? '').trim() === '0'
      const rootParsed = extractHtmlWithImages(rootRaw.content || '', {
        maxLen: isChildFirstPage ? 20000 : 400,
        includeImages,
        maxImages: 10,
      })
      const rootAuthorObj = rootRaw.author?.member || rootRaw.author
      const rootLikes = Number(rootRaw.like_count ?? rootRaw.vote_count ?? 0)
      const rootReplies = Number(rootRaw.child_comment_count ?? rootRaw.reply_comment_count ?? data?.counts?.total_counts ?? 0)
      const rootCreated = rootRaw.created_time ? new Date(rootRaw.created_time * 1000).toISOString() : ''
      const rootIp = extractCommentIp(rootRaw)
      const rootIsAuthor = isCommentAuthor(rootRaw)
      rootComment = {
        id: String(rootRaw.id || target.id),
        author: rootAuthorObj?.name || '匿名用户',
        ...extractAuthorMeta(rootAuthorObj),
        ...(rootIsAuthor ? { isAuthor: true } : {}),
        ...(rootLikes ? { likeCount: rootLikes } : {}),
        ...(rootReplies ? { replyCount: rootReplies } : {}),
        ...(rootCreated ? { createdTime: rootCreated } : {}),
        ...(rootIp ? { ipInfo: rootIp } : {}),
        content: rootParsed.text,
        ...buildImageFields(rootParsed.images, 6, rootParsed.totalImages),
      }
    }

    const rows = Array.isArray(data?.data) ? data.data : []
    const comments = rows.map((c) => formatChildComment(c, { includeImages, maxLen: 1500, maxImages: 6 }))

    const rawNextOffset = !data?.paging?.is_end ? extractNextOffsetFromUrl(data?.paging?.next) : null
    const isEnd = Boolean(data?.paging?.is_end || rows.length === 0 || !rawNextOffset)
    return {
      targetType: 'comment',
      targetId: target.id,
      order: orderBy === 'score' ? 'normal' : 'ts',
      ...(rootComment ? { rootComment } : {}),
      totalCount: Number(data?.counts?.total_counts ?? data?.paging?.totals ?? comments.length),
      count: comments.length,
      isEnd,
      nextOffset: isEnd ? null : rawNextOffset,
      comments,
    }
  }

  const sortOrder = order === 'ts' || order === 'latest' ? 'ts' : 'normal'
  const kwRaw = String(keyword || '').trim()
  const kwLower = kwRaw.toLowerCase()
  const filterAuthor = Boolean(onlyAuthor)
  const isFiltering = filterAuthor || Boolean(kwLower)
  const safeMaxPages = isFiltering
    ? Math.max(1, Math.min(5, Math.trunc(Number(maxPages) || 3)))
    : 1

  const comments = []
  const seenIds = new Set()
  let curOffset = String(offset ?? '').trim()
  let pagesScanned = 0
  let totalCount = 0
  let isEnd = false
  let nextOffset = null
  let abortedInfo = null

  const formatRootRow = (c) => {
    const parsed = extractHtmlWithImages(c.content || '', { maxLen: 1500, includeImages, maxImages: 10 })
    const replyCount = Number(c.child_comment_count ?? c.reply_comment_count ?? 0)
    const childList = (c.child_comments || []).slice(0, 5).map((sub) => formatChildComment(sub, { includeImages, maxLen: 800, maxImages: 4 }))
    const hasMoreReplies = replyCount > childList.length
    const authorObj = c.author?.member || c.author
    const likeCount = Number(c.like_count ?? c.vote_count ?? 0)
    const createdTime = c.created_time ? new Date(c.created_time * 1000).toISOString() : ''
    const ipInfo = extractCommentIp(c)
    const isAuthor = isCommentAuthor(c)
    return {
      id: String(c.id || ''),
      author: authorObj?.name || '匿名用户',
      ...extractAuthorMeta(authorObj),
      ...(isAuthor ? { isAuthor: true } : {}),
      ...(likeCount ? { likeCount } : {}),
      ...(replyCount ? { replyCount } : {}),
      ...(hasMoreReplies ? { hasMoreReplies: true } : {}),
      ...(createdTime ? { createdTime } : {}),
      ...(ipInfo ? { ipInfo } : {}),
      content: parsed.text,
      ...buildImageFields(parsed.images, 6, parsed.totalImages),
      ...(childList.length ? { childComments: childList } : {}),
    }
  }

  const matchesFilter = (item) => {
    if (!isFiltering) return true
    const children = Array.isArray(item.childComments) ? item.childComments : []
    const authorOk = !filterAuthor || Boolean(item.isAuthor) || children.some((sc) => sc.isAuthor)
    if (!authorOk) return false
    if (!kwLower) return true
    const selfHit = String(item.content || '').toLowerCase().includes(kwLower) || String(item.author || '').toLowerCase().includes(kwLower)
    if (selfHit && (!filterAuthor || item.isAuthor)) return true
    return children.some((sc) => {
      if (filterAuthor && !sc.isAuthor) return false
      return String(sc.content || '').toLowerCase().includes(kwLower) || String(sc.author || '').toLowerCase().includes(kwLower)
    })
  }

  for (let p = 0; p < safeMaxPages; p++) {
    if (p > 0) await jitterDelay(700, 1200)
    let pageRes
    try {
      pageRes = await fetchRootCommentsRaw({
        plural: target.plural,
        id: target.id,
        sortOrder,
        limit: ROOT_COMMENT_PAGE_SIZE,
        offset: curOffset,
        account: acc,
      })
    } catch (err) {
      if (isFatalZhihuError(err) && comments.length > 0) {
        abortedInfo = {
          aborted: true,
          abortErrorCode: err.code,
          abortError: err.message,
          ...(err.detail?.redirect ? { riskUrl: err.detail.redirect } : {}),
        }
        break
      }
      throw err
    }
    const { data, source } = pageRes
    pagesScanned++
    const rows = Array.isArray(data?.data) ? data.data : []
    totalCount = Number(data?.counts?.total_counts ?? data?.paging?.totals ?? data?.common_counts ?? totalCount)

    for (const row of rows) {
      const item = formatRootRow(row)
      if (!item.id || seenIds.has(item.id)) continue
      seenIds.add(item.id)
      if (matchesFilter(item)) {
        comments.push(item)
      }
    }

    const rawNextOffset = !data?.paging?.is_end
      ? (source === 'v5'
          ? extractNextOffsetFromUrl(data?.paging?.next)
          : String((/^\d+$/.test(curOffset) ? Math.max(0, Math.trunc(Number(curOffset))) : 0) + rows.length))
      : null
    isEnd = Boolean(data?.paging?.is_end || rows.length === 0 || !rawNextOffset)
    nextOffset = isEnd ? null : rawNextOffset
    if (isEnd || !isFiltering || comments.length >= ROOT_COMMENT_PAGE_SIZE) break
    curOffset = rawNextOffset
  }

  return {
    targetType: target.type,
    targetId: target.id,
    order: sortOrder,
    ...(isFiltering ? { pagesScanned, filter: { ...(filterAuthor ? { onlyAuthor: true } : {}), ...(kwRaw ? { keyword: kwRaw } : {}) } } : {}),
    ...(abortedInfo || {}),
    totalCount: totalCount || comments.length,
    count: comments.length,
    isEnd,
    nextOffset: isEnd ? null : nextOffset,
    comments,
    ...(isFiltering ? { note: '仅扫描主评及服务端预览子评（未逐楼展开折叠楼中楼，防风控上限 5 页）。' } : {}),
  }
}

// ─── Feature 6: 读取用户收藏夹列表 & 指定收藏夹内的条目 ───
export async function fetchUserCollections({ urlToken = '', collectionId = '', offset = 0, limit, maxChars = 4000 } = {}) {
  const acc = requireActiveAccount()
  const token = String(urlToken || acc.urlToken || '').trim()
  const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0))
  const safeLimit = Math.max(1, Math.min(20, Math.trunc(Number(limit) || 20)))
  const listLimit = Math.max(1, Math.min(50, Math.trunc(Number(limit) || 50)))
  const itemMaxChars = Math.max(200, Math.min(60000, Math.trunc(Number(maxChars) || 4000)))

  let cid = String(collectionId || '').trim()
  const colUrlMatch = cid.match(/collection\/(\d+)/i)
  if (colUrlMatch) cid = colUrlMatch[1]

  const mapCollectionMeta = (c) => ({
    id: String(c.id || ''),
    title: cleanHtml(c.title || '', 120),
    description: cleanHtml(c.description || '', 300),
    itemCount: Number(c.item_count || 0),
    followerCount: Number(c.follower_count || 0),
    isPublic: Boolean(c.is_public),
    isDefault: Boolean(c.is_default),
    updatedTime: c.updated_time ? new Date(c.updated_time * 1000).toISOString() : '',
    url: `${ORIGIN}/collection/${c.id}`,
  })

  // 如果未传 collectionId，或者传的是收藏夹名字（非纯数字），先拉取用户的收藏夹列表
  if (!cid || !/^\d+$/.test(cid)) {
    if (!token) throw new ZhihuError('NO_URL_TOKEN', '当前账号缺少 urlToken，请先运行连通性检测或传入收藏夹 ID')
    if (!cid) {
      const listUrl = `${ORIGIN}/api/v4/people/${encodeURIComponent(token)}/collections?offset=${safeOffset}&limit=${listLimit}`
      const listData = await zhihuFetchJson(listUrl, { account: acc })
      const collections = (listData?.data || []).map(mapCollectionMeta)
      const totals = listData?.paging?.totals !== undefined ? Number(listData.paging.totals) : undefined
      const isEnd = Boolean(listData?.paging?.is_end || collections.length === 0)
      const isSelfList = Boolean(acc.urlToken && token.toLowerCase() === acc.urlToken.toLowerCase())
      return {
        mode: 'list_collections',
        ...(isSelfList ? { account: acc.name } : {}),
        urlToken: token,
        offset: safeOffset,
        limit: listLimit,
        count: collections.length,
        ...(totals !== undefined ? { totals } : {}),
        isEnd,
        nextOffset: isEnd ? null : safeOffset + collections.length,
        collections,
      }
    }
    const collections = []
    let pageOffset = 0
    for (let page = 0; page < 4; page++) {
      if (page > 0) await jitterDelay(250, 450)
      const listUrl = `${ORIGIN}/api/v4/people/${encodeURIComponent(token)}/collections?offset=${pageOffset}&limit=50`
      const listData = await zhihuFetchJson(listUrl, { account: acc })
      const rows = (listData?.data || []).map(mapCollectionMeta)
      collections.push(...rows)
      if (listData?.paging?.is_end || rows.length === 0) break
      pageOffset += rows.length
    }
    const matched = collections.find((c) => c.title === cid) || collections.find((c) => c.title.includes(cid))
    if (!matched) {
      throw new ZhihuError('NOT_FOUND', `在账号「${acc.name}」下找不到名为「${cid}」的收藏夹。可用收藏夹：${collections.map((c) => `${c.title}(${c.id})`).join('、')}`)
    }
    cid = matched.id
    await jitterDelay(600, 1100)
  }

  const itemsUrl = `${ORIGIN}/api/v4/collections/${cid}/items?offset=${safeOffset}&limit=${safeLimit}`
  const itemsData = await zhihuFetchJson(itemsUrl, { account: acc })
  const rows = Array.isArray(itemsData?.data) ? itemsData.data : []
  const includeImages = resolveImageMode(undefined, readSettings()) !== 'off'
  const items = rows.map((row, i) => {
    const c = row?.content || row?.target || row || {}
    const isAnswer = c.type === 'answer'
    const qid = isAnswer ? String(c.question?.id || '') : ''
    const id = String(c.id || '')
    const parsed = extractHtmlWithImages(c.content || c.excerpt || '', { maxLen: itemMaxChars, includeImages })
    const fullText = parsed.text
    const isPaid = isPaidTarget(c, row) || /使用 App 查看完整内容|该付费内容的完整版|盐选专栏/.test(fullText)
    const cCreated = Number(c.created_time || c.created || 0)
    return {
      index: safeOffset + i + 1,
      id,
      type: c.type || 'answer',
      title: cleanHtml(c.question?.title || c.title || '(无标题)', 200),
      author: c.author?.name || '匿名用户',
      ...extractAuthorMeta(c.author),
      voteupCount: Number(c.voteup_count ?? c.like_count ?? 0),
      commentCount: Number(c.comment_count ?? 0),
      ...(cCreated > 0 ? { createdTime: new Date(cCreated * 1000).toISOString() } : {}),
      isPaid,
      url: isAnswer && qid ? `${ORIGIN}/question/${qid}/answer/${id}` : (c.type === 'article' ? `${ZHUANLAN}/p/${id}` : (c.url || '')),
      content: fullText,
      ...buildImageFields(parsed.images, 6, parsed.totalImages),
    }
  })

  return {
    mode: 'collection_items',
    collectionId: cid,
    url: `${ORIGIN}/collection/${cid}`,
    offset: safeOffset,
    limit: safeLimit,
    count: items.length,
    isEnd: Boolean(itemsData?.paging?.is_end || items.length === 0),
    nextOffset: (itemsData?.paging?.is_end || items.length === 0) ? null : safeOffset + items.length,
    items,
  }
}

// ─── Feature 7: 收藏夹条目管理（批量/单条取消收藏或添加收藏，内置防风控随机间隔） ───
export async function manageCollectionItems({ collectionId, action = 'remove', items = [], intervalMinMs = 2400, intervalMaxMs = 3800 } = {}) {
  const acc = requireActiveAccount()
  let cid = String(collectionId || '').trim()
  const colUrlMatch = cid.match(/collection\/(\d+)/i)
  if (colUrlMatch) cid = colUrlMatch[1]
  if (!cid) throw new ZhihuError('BAD_INPUT', '请提供收藏夹 ID 或收藏夹名称（如 "待看"）')

  if (!/^\d+$/.test(cid)) {
    const colList = await fetchUserCollections({ urlToken: acc.urlToken })
    const matched = (colList.collections || []).find((c) => c.title === cid) || (colList.collections || []).find((c) => c.title.includes(cid))
    if (!matched) throw new ZhihuError('NOT_FOUND', `找不到名为「${cid}」的收藏夹`)
    cid = matched.id
    await jitterDelay(700, 1200)
  }

  const normalized = (Array.isArray(items) ? items : [items])
    .filter(Boolean)
    .map((item) => {
      if (typeof item === 'string' || typeof item === 'number') {
        const parsed = parseZhihuTarget(String(item))
        return { id: parsed.id, type: parsed.type }
      }
      const parsed = parseZhihuTarget(String(item.url || item.id || ''), item.type || '')
      return { id: parsed.id, type: parsed.type }
    })

  if (!normalized.length) throw new ZhihuError('BAD_INPUT', '请提供至少一个要操作的回答/文章 ID 或链接')

  const minDelay = Math.max(800, Math.min(15000, Number(intervalMinMs) || 2400))
  const maxDelay = Math.max(minDelay + 200, Math.min(20000, Number(intervalMaxMs) || 3800))
  const results = []
  let succeeded = 0
  let failed = 0
  let abortedInfo = null

  for (let i = 0; i < normalized.length; i++) {
    if (i > 0) await jitterDelay(minDelay, maxDelay)
    const t = normalized[i]
    const isRemove = action !== 'add'
    const url = isRemove
      ? `${ORIGIN}/api/v4/collections/${cid}/contents/${t.id}?content_type=${encodeURIComponent(t.type)}`
      : `${ORIGIN}/api/v4/collections/${cid}/contents?content_id=${encodeURIComponent(t.id)}&content_type=${encodeURIComponent(t.type)}`
    try {
      await zhihuFetchJson(url, {
        account: acc,
        method: isRemove ? 'DELETE' : 'POST',
        extraHeaders: { Referer: `${ORIGIN}/collection/${cid}` },
      })
      succeeded++
      results.push({ id: t.id, type: t.type, ok: true })
    } catch (err) {
      if (isFatalZhihuError(err)) {
        if (succeeded === 0 && results.length === 0) throw err
        failed++
        results.push({ id: t.id, type: t.type, ok: false, errorCode: err.code, error: err.message })
        abortedInfo = {
          aborted: true,
          abortErrorCode: err.code,
          abortError: err.message,
          ...(err.detail?.redirect ? { riskUrl: err.detail.redirect } : {}),
          skipped: normalized.length - i - 1,
        }
        break
      }
      failed++
      results.push({ id: t.id, type: t.type, ok: false, errorCode: err?.code || 'HTTP_ERROR', error: err?.message || String(err) })
    }
  }

  return {
    collectionId: cid,
    action: action !== 'add' ? 'remove' : 'add',
    total: normalized.length,
    succeeded,
    failed,
    ...(abortedInfo || {}),
    intervalRangeMs: [minDelay, maxDelay],
    results,
  }
}

// ─── Feature 7b: 新建 / 删除收藏夹 ───
export async function createCollection({ title, description = '', isPublic = false } = {}) {
  const acc = requireActiveAccount()
  const cleanTitle = String(title || '').trim()
  if (!cleanTitle) {
    throw new ZhihuError('BAD_INPUT', '新建收藏夹需要提供非空标题 title')
  }
  const cleanDesc = String(description || '').trim()
  const pub = Boolean(isPublic)
  const referer = acc.urlToken
    ? `${ORIGIN}/people/${encodeURIComponent(acc.urlToken)}/collections`
    : `${ORIGIN}/`

  const res = await zhihuFetchJson(`${ORIGIN}/api/v4/collections`, {
    account: acc,
    method: 'POST',
    body: {
      title: cleanTitle,
      description: cleanDesc,
      is_public: pub,
    },
    extraHeaders: { Referer: referer },
  })

  if (res?.status !== undefined && Number(res.status) !== 100) {
    throw new ZhihuError('HTTP_ERROR', res?.message || `新建收藏夹失败（状态码 ${res.status}）`)
  }
  const col = res?.collection || res
  const id = String(col?.id || '').trim()
  if (!/^\d+$/.test(id)) {
    throw new ZhihuError('HTTP_ERROR', res?.message || '知乎未返回新建收藏夹 ID')
  }

  return {
    action: 'create',
    created: true,
    collection: {
      id,
      title: cleanHtml(col.title || cleanTitle, 120),
      description: cleanHtml(col.description || cleanDesc, 300),
      isPublic: Boolean(col.is_public),
      isDefault: Boolean(col.is_default),
      itemCount: Number(col.item_count || 0),
      followerCount: Number(col.follower_count || 0),
      createdTime: col.created_time ? new Date(col.created_time * 1000).toISOString() : '',
      updatedTime: col.updated_time ? new Date(col.updated_time * 1000).toISOString() : '',
      url: `${ORIGIN}/collection/${id}`,
    },
  }
}

async function resolveOwnedCollectionIdExact(collectionId, acc, actionLabel) {
  let cid = String(collectionId || '').trim()
  const colUrlMatch = cid.match(/collection\/(\d+)/i)
  if (colUrlMatch) cid = colUrlMatch[1]
  if (!cid) {
    throw new ZhihuError('BAD_INPUT', `${actionLabel}需要提供 collectionId（纯数字 ID、链接或精确名称）`)
  }
  if (/^\d+$/.test(cid)) {
    const meta = await zhihuFetchJson(`${ORIGIN}/api/v4/collections/${cid}`, { account: acc })
    const cInfo = meta?.collection || meta
    return {
      id: cid,
      title: cleanHtml(cInfo?.title || '', 120),
      description: cleanHtml(cInfo?.description || '', 300),
      isPublic: Boolean(cInfo?.is_public),
      isDefault: Boolean(cInfo?.is_default),
      itemCount: cInfo?.item_count !== undefined ? Number(cInfo.item_count || 0) : null,
    }
  }
  const all = []
  let pageOffset = 0
  for (let page = 0; page < 4; page++) {
    if (page > 0) await jitterDelay(250, 450)
    const colList = await fetchUserCollections({ urlToken: acc.urlToken, offset: pageOffset, limit: 50 })
    all.push(...(colList.collections || []))
    if (colList.isEnd || !colList.collections?.length) break
    pageOffset = colList.nextOffset ?? (pageOffset + colList.collections.length)
  }
  const exactMatches = all.filter((c) => c.title === cid)
  if (exactMatches.length === 0) {
    throw new ZhihuError('NOT_FOUND', `找不到名称完全匹配「${cid}」的收藏夹（${actionLabel}不允许模糊匹配，请传纯数字 ID）`)
  }
  if (exactMatches.length > 1) {
    throw new ZhihuError('BAD_INPUT', `存在多个名为「${cid}」的收藏夹：${exactMatches.map((c) => c.id).join('、')}，请改传纯数字 ID`)
  }
  return exactMatches[0]
}

export async function updateCollection({ collectionId, title, description, isPublic } = {}) {
  const acc = requireActiveAccount()
  if (title === undefined && description === undefined && isPublic === undefined) {
    throw new ZhihuError('BAD_INPUT', '请至少提供一个要修改的字段：title / description / isPublic')
  }
  const existing = await resolveOwnedCollectionIdExact(collectionId, acc, '编辑收藏夹')
  const nextTitle = title !== undefined ? String(title).trim() : existing.title
  if (!nextTitle) {
    throw new ZhihuError('BAD_INPUT', '收藏夹名称不能为空')
  }
  const nextDesc = description !== undefined ? String(description).trim() : existing.description
  const nextPublic = isPublic !== undefined ? Boolean(isPublic) : existing.isPublic
  await jitterDelay(250, 500)

  const res = await zhihuFetchJson(`${ORIGIN}/api/v4/collections/${existing.id}`, {
    account: acc,
    method: 'PUT',
    body: {
      title: nextTitle,
      description: nextDesc,
      is_public: nextPublic,
    },
    extraHeaders: { Referer: `${ORIGIN}/collection/${existing.id}` },
  })
  const col = res?.collection || res
  return {
    action: 'update',
    updated: true,
    collection: {
      id: String(col?.id || existing.id),
      title: cleanHtml(col?.title ?? nextTitle, 120),
      description: cleanHtml(col?.description ?? nextDesc, 300),
      isPublic: Boolean(col?.is_public ?? nextPublic),
      isDefault: Boolean(col?.is_default ?? existing.isDefault),
      itemCount: Number(col?.item_count ?? existing.itemCount ?? 0),
      followerCount: Number(col?.follower_count || 0),
      updatedTime: col?.updated_time ? new Date(col.updated_time * 1000).toISOString() : '',
      url: `${ORIGIN}/collection/${col?.id || existing.id}`,
    },
  }
}

export async function fetchCollectionMembership({ target, type = '' } = {}) {
  const acc = requireActiveAccount()
  const raw = String(target || '').trim()
  if (!raw) throw new ZhihuError('BAD_INPUT', '请提供回答或文章的 ID / 链接')
  const parsed = parseZhihuTarget(raw, type)
  if (!['answer', 'article'].includes(parsed.type)) {
    throw new ZhihuError('BAD_INPUT', `查询所在收藏夹仅支持 answer / article，当前识别为：${parsed.type}`)
  }
  const url = `${API_ORIGIN}/collections/contents/${encodeURIComponent(parsed.type)}/${encodeURIComponent(parsed.id)}?limit=50`
  const data = await zhihuFetchJson(url, { account: acc })
  const collections = (data?.data || []).map((c) => ({
    id: String(c.id || ''),
    title: cleanHtml(c.title || '', 120),
    isPublic: Boolean(c.is_public),
    isFavorited: Boolean(c.is_favorited),
    itemCount: Number(c.item_count || 0),
    url: `${ORIGIN}/collection/${c.id}`,
  }))
  return {
    mode: 'contains',
    targetId: parsed.id,
    targetType: parsed.type,
    favoritedCount: collections.filter((c) => c.isFavorited).length,
    totalCollections: collections.length,
    collections,
  }
}

export async function deleteCollection({ collectionId } = {}) {
  const acc = requireActiveAccount()
  const target = await resolveOwnedCollectionIdExact(collectionId, acc, '删除收藏夹')
  if (target.isDefault) {
    throw new ZhihuError('BAD_INPUT', `「${target.title || target.id}」(${target.id}) 是默认收藏夹，不支持删除`)
  }
  await jitterDelay(250, 500)

  const res = await zhihuFetchJson(`${ORIGIN}/api/v4/collections/${target.id}`, {
    account: acc,
    method: 'DELETE',
    extraHeaders: { Referer: `${ORIGIN}/collection/${target.id}` },
    allowEmpty: true,
  })
  if (res && res.success === false) {
    throw new ZhihuError('HTTP_ERROR', res?.message || `删除收藏夹 ${target.id} 失败`)
  }

  return {
    action: 'delete',
    deleted: true,
    collectionId: target.id,
    ...(target.title ? { title: target.title } : {}),
    ...(target.itemCount !== null && target.itemCount !== undefined ? { previousItemCount: target.itemCount } : {}),
    response: res,
  }
}

function isSoiaShareUrl(url) {
  return /^https?:\/\/soia\.zhihu\.com\/km_paid_content\/share\b/i.test(String(url || '').trim())
}

function parseSaltColumnUrl(raw) {
  const s = String(raw || '')
  const secMatch = s.match(/(?:paid_column|remix\/well|pub\/book|xen\/market\/[^/]+)\/(\d+)(?:\/section\/(\d+))?/i)
  if (secMatch) {
    return { skuId: secMatch[1], sectionId: secMatch[2] || '' }
  }
  return null
}

function stripUrlQuery(rawUrl) {
  const s = String(rawUrl || '').trim()
  if (!s) return ''
  try {
    const u = new URL(s)
    return `${u.origin}${u.pathname}`
  } catch {
    return s.split('?')[0]
  }
}

function formatSearchSaltItem(obj) {
  if (!obj || typeof obj !== 'object') return null
  const url = stripUrlQuery(obj.url || obj.slave_url || '')
  const parsed = parseSaltColumnUrl(url)
  const sectionId = String(obj.commodity_id || parsed?.sectionId || obj.id || '').trim()
  const skuId = String(parsed?.skuId || '').trim()
  const title = cleanHtml(obj.body?.title || obj.title || '', 200)
  const excerpt = cleanHtml(obj.body?.description || obj.excerpt || '', 800)
  if (!title && !excerpt && !url) return null
  const fromRaw = cleanHtml(obj.body?.authors?.[0]?.name || '', 120)
  const tags = Array.isArray(obj.topic_label_list)
    ? obj.topic_label_list.map((t) => cleanHtml(t?.text || '', 40)).filter(Boolean)
    : []
  const pubAt = Number(obj.body?.publish_at || 0)
  return {
    type: 'salt_section',
    commodityType: String(obj.commodity_type || ''),
    skuId,
    sectionId,
    title,
    ...(fromRaw ? { fromWork: fromRaw } : {}),
    ...(obj.body?.show_author ? { author: cleanHtml(obj.body.show_author, 100) } : {}),
    ...(obj.finish_label?.text ? { finishLabel: String(obj.finish_label.text) } : {}),
    ...(tags.length ? { tags } : {}),
    ...(pubAt > 0 ? { publishTime: new Date(pubAt * 1000).toISOString() } : {}),
    url,
    excerpt,
  }
}

async function fetchSaltCatalog(skuId, account, { offset = 0, limit = 20 } = {}) {
  const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0))
  const safeLimit = Math.max(1, Math.min(50, Math.trunc(Number(limit) || 20)))
  const cat = await zhihuFetchJson(
    `${API_ORIGIN}/remix/well/${skuId}/catalog?offset=${safeOffset}&limit=${safeLimit}&order_by=global_idx&is_new_column=true`,
    { account }
  )
  const rows = Array.isArray(cat?.data) ? cat.data : []
  if (!rows.length) {
    return safeOffset === 0 ? null : {
      offset: safeOffset,
      limit: safeLimit,
      totalCount: Number(cat?.paging?.totals || 0),
      isEnd: true,
      nextOffset: null,
      chapters: [],
    }
  }
  const first = rows[0]
  const metaItems = [...(Array.isArray(first?.meta_v3) ? first.meta_v3 : []), ...(Array.isArray(first?.meta_v2) ? first.meta_v2 : [])]
    .map((m) => String(m?.content || '').trim())
    .filter(Boolean)
  const pickMeta = (re) => metaItems.find((s) => re.test(s)) || ''
  const totalCount = Number(cat?.paging?.totals || rows.length)
  const isEnd = Boolean(cat?.paging?.is_end || safeOffset + rows.length >= totalCount)
  return {
    offset: safeOffset,
    limit: safeLimit,
    totalCount,
    isEnd,
    nextOffset: isEnd ? null : safeOffset + rows.length,
    firstSectionId: String(first?.id || ''),
    title: cleanHtml(first?.title || '', 200),
    wordCount: first?.meta?.media || pickMeta(/字$/),
    likeCount: pickMeta(/点赞$/),
    commentCount: first?.meta?.comment || pickMeta(/评论$/),
    progress: first?.meta?.tip || pickMeta(/已读完|已看完/),
    chapters: rows.map((s, idx) => ({
      index: safeOffset + idx + 1,
      id: String(s?.id || ''),
      title: cleanHtml(s?.title || '', 200),
      isFree: Boolean(s?.is_free || s?.can_experience),
      ...(s?.meta?.media ? { wordCount: String(s.meta.media) } : {}),
      ...(s?.meta?.comment ? { commentCount: String(s.meta.comment) } : {}),
      ...(s?.meta?.tip ? { progress: String(s.meta.tip) } : {}),
    })),
  }
}

export async function readSaltCatalog(input, { offset = 0, limit = 20 } = {}) {
  const acc = requireActiveAccount()
  const resolved = await resolveFinalUrl(input, acc)
  const raw = resolved.url
  if (isSoiaShareUrl(raw)) {
    throw new ZhihuError('UNSUPPORTED_URL', '这是知乎 App 唤端空壳链（soia.zhihu.com/km_paid_content/share），不包含作品 ID。请改传作品名或 paid_column 链接。')
  }
  const parsed = parseSaltColumnUrl(raw)
  let skuId = parsed?.skuId || (/^\d+$/.test(String(input || '').trim()) ? String(input).trim() : '')
  let title = ''
  if (!skuId) {
    const saltRes = await zhihuFetchJson(`${ORIGIN}/api/v4/search_v3?t=km_general&q=${encodeURIComponent(String(input || '').trim())}&offset=0&limit=5`, { account: acc })
    const hits = (saltRes?.data || []).map((row) => formatSearchSaltItem(row?.object)).filter(Boolean)
    const lower = String(input || '').trim().toLowerCase()
    const matched = hits.find((it) => it.title.toLowerCase() === lower) || hits[0]
    if (!matched?.skuId) {
      throw new ZhihuError('NOT_FOUND', `未找到与「${input}」匹配的盐言作品`)
    }
    skuId = matched.skuId
    title = matched.title || ''
  }
  const cat = await fetchSaltCatalog(skuId, acc, { offset, limit })
  if (!cat) {
    throw new ZhihuError('NOT_FOUND', `未读取到盐言作品 ${skuId} 的目录`)
  }
  return {
    kind: 'salt_catalog',
    skuId,
    ...(title ? { queryTitle: title } : {}),
    ...cat,
  }
}

function formatSearchPeopleItem(obj) {
  if (!obj || typeof obj !== 'object') return null
  const id = String(obj.id || '').trim()
  const urlToken = String(obj.url_token || '').trim()
  const name = cleanHtml(obj.name || '', 120)
  if (!name && !urlToken) return null
  const profilePath = obj.user_type === 'organization' || obj.is_org ? 'org' : 'people'
  return {
    type: 'people',
    id,
    name,
    urlToken,
    headline: cleanHtml(obj.headline || '', 240),
    followerCount: Number(obj.follower_count || 0),
    answerCount: Number(obj.answer_count || 0),
    articlesCount: Number(obj.articles_count || 0),
    voteupCount: Number(obj.voteup_count || 0),
    ...(urlToken ? { url: `${ORIGIN}/${profilePath}/${urlToken}` } : {}),
  }
}

// ─── Feature 8: 知乎综合、用户与盐言搜索（纯签名 v4 search_v3 接口） ───
export async function searchZhihu(query, { type = 'general', limit = 10, offset = 0 } = {}) {
  const acc = requireActiveAccount()
  const q = String(query || '').trim()
  if (!q) throw new ZhihuError('BAD_INPUT', '请输入搜索关键词')
  const rawType = String(type || 'general').trim().toLowerCase()
  const searchType = rawType === 'people' ? 'people' : (rawType === 'salt' ? 'salt' : 'general')
  const apiType = searchType === 'salt' ? 'km_general' : searchType
  const safeLimit = Math.max(1, Math.min(20, Math.trunc(Number(limit) || 10)))
  const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0))
  const url = `${ORIGIN}/api/v4/search_v3?t=${apiType}&q=${encodeURIComponent(q)}&offset=${safeOffset}&limit=${safeLimit}`
  const data = await zhihuFetchJson(url, { account: acc })
  const items = []
  for (const row of data?.data || []) {
    const obj = row?.object
    if (!obj) continue
    if (searchType === 'salt') {
      if (row?.type === 'knowledge_ad' || obj.commodity_type === 'paid_column_chapter' || /paid_column/i.test(obj.url || obj.slave_url || '')) {
        const saltItem = formatSearchSaltItem(obj)
        if (saltItem) items.push(saltItem)
      }
      continue
    }
    if (obj.type === 'people') {
      const person = formatSearchPeopleItem(obj)
      if (person) items.push(person)
      continue
    }
    if (searchType === 'people') continue
    if (!['answer', 'article', 'question'].includes(obj.type)) continue
    const id = String(obj.id || '')
    const qid = String(obj.question?.id || '')
    const title = cleanHtml(obj.question?.name || obj.question?.title || obj.title || '', 200)
    const content = cleanHtml(obj.content || obj.excerpt || '', 500)
    if (!title && !content) continue
    items.push({
      type: obj.type,
      id,
      title,
      author: obj.author?.name || '',
      ...extractAuthorMeta(obj.author),
      voteupCount: Number(obj.voteup_count || 0),
      commentCount: Number(obj.comment_count || 0),
      isPaid: isPaidTarget(obj, row),
      url: obj.type === 'answer' && qid ? `${ORIGIN}/question/${qid}/answer/${id}` : (obj.type === 'article' ? `${ZHUANLAN}/p/${id}` : `${ORIGIN}/question/${id}`),
      excerpt: content,
    })
  }
  const rawCount = Array.isArray(data?.data) ? data.data.length : 0
  const nextOffRaw = !data?.paging?.is_end ? extractNextOffsetFromUrl(data?.paging?.next) : null
  const isEnd = Boolean(data?.paging?.is_end || rawCount === 0)
  const parsedNextOff = nextOffRaw !== null && /^\d+$/.test(nextOffRaw) ? Number(nextOffRaw) : (safeOffset + rawCount)
  return {
    query: q,
    type: searchType,
    offset: safeOffset,
    count: items.length,
    isEnd,
    nextOffset: isEnd ? null : parsedNextOff,
    items,
  }
}

async function resolveMemberByNickname(nickname, acc) {
  const q = String(nickname || '').trim()
  const url = `${ORIGIN}/api/v4/search_v3?t=people&q=${encodeURIComponent(q)}&offset=0&limit=10`
  const data = await zhihuFetchJson(url, { account: acc })
  const valid = []
  const seen = new Set()
  for (const row of data?.data || []) {
    const obj = row?.object
    if (obj?.type !== 'people') continue
    const item = formatSearchPeopleItem(obj)
    if (!item || !item.urlToken || seen.has(item.urlToken)) continue
    seen.add(item.urlToken)
    valid.push(item)
  }
  if (!valid.length) {
    throw new ZhihuError('NOT_FOUND', `未找到名为「${q}」的知乎用户`)
  }
  const lower = q.toLowerCase()
  const exact = valid.filter((it) => it.name.toLowerCase() === lower)
  if (exact.length >= 1) {
    // 知乎常有大量 0 赞 0 答的同名小号，优先选有创作/赞同/粉丝的首位精确同名答主，并附带其余同名候选备查
    const activeExact = exact.filter((it) => it.voteupCount > 0 || it.answerCount > 0 || it.articlesCount > 0 || it.followerCount >= 10)
    const chosen = activeExact[0] || exact[0]
    const others = exact.filter((it) => it.urlToken !== chosen.urlToken).slice(0, 5)
    return { token: chosen.urlToken, otherCandidates: others, candidates: null }
  }
  if (valid.length === 1) {
    return { token: valid[0].urlToken, otherCandidates: [], candidates: null }
  }
  return {
    token: '',
    otherCandidates: [],
    candidates: valid.slice(0, 8),
  }
}

// ─── Feature 9: 读取用户主页信息与高赞/最新回答 ───
export async function fetchMemberProfile(input, { sortBy = 'voteups', limit = 10, offset = 0, cursor = '', maxChars = 4000, listType = '', keyword = '' } = {}) {
  const acc = requireActiveAccount()
  const raw = String(input || '').trim()
  if (!raw) throw new ZhihuError('BAD_INPUT', '请提供知乎用户主页链接、urlToken 或答主昵称')
  const urlMatch = raw.match(/zhihu\.com\/(?:people|org)\/([A-Za-z0-9_-]+)/i)
  const cleaned = raw.replace(/^@/, '').trim()
  const looksLikeToken = !urlMatch && /^[A-Za-z0-9_-]+$/.test(cleaned)

  const safeLimit = Math.max(1, Math.min(20, Math.trunc(Number(limit) || 10)))
  const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0))
  const itemMaxChars = Math.max(200, Math.min(30000, Math.trunc(Number(maxChars) || 4000)))
  const sort = sortBy === 'created' || sortBy === 'latest' ? 'created' : 'voteups'
  const lt = String(listType || '').trim().toLowerCase()
  const allowedListTypes = ['pins', 'followees', 'followers', 'following_columns', 'following_questions', 'following_favlists', 'included_articles', 'column_contributions', 'published_articles']
  if (lt && !allowedListTypes.includes(lt)) {
    throw new ZhihuError('BAD_INPUT', `不支持的 listType：${lt}，可选 ${allowedListTypes.join(' / ')}`)
  }
  const kw = String(keyword || '').trim()

  const fetchMemberMeta = (t) => zhihuFetchJson(
    `${ORIGIN}/api/v4/members/${encodeURIComponent(t)}?include=allow_message,is_followed,is_following,is_blocking,is_org,gender,ip_info,badge_v2,locations,business,educations,employments,answer_count,follower_count,following_count,articles_count,voteup_count,thanked_count,favorited_count,description,headline`,
    { account: acc }
  )

  let token = urlMatch ? urlMatch[1] : (looksLikeToken ? cleaned : '')
  let p = null
  let otherCandidates = []

  if (token) {
    try {
      p = await fetchMemberMeta(token)
    } catch (err) {
      if (isFatalZhihuError(err) || urlMatch || err?.detail?.httpStatus !== 404) throw err
      // 传入纯英文/数字可能是用户昵称而非 urlToken，404 时自动退回昵称搜人
      token = ''
    }
  }

  if (!p) {
    const resolved = await resolveMemberByNickname(cleaned, acc)
    if (!resolved.token) {
      return {
        kind: 'member_candidates',
        query: raw,
        count: resolved.candidates.length,
        message: `未找到与「${cleaned}」完全同名的用户，以下是相近的知乎用户候选，请选定 urlToken 或主页链接后再次调用 zhihu_member。`,
        candidates: resolved.candidates,
      }
    }
    token = resolved.token
    otherCandidates = resolved.otherCandidates || []
    await jitterDelay(350, 700)
    p = await fetchMemberMeta(token)
  }

  const genderLabel = p.gender === 1 ? '男' : (p.gender === 0 ? '女' : '')
  const ipInfo = String(p.ip_info || '').trim()
  const locations = Array.isArray(p.locations) ? p.locations.map((x) => String(x?.name || '').trim()).filter(Boolean) : []
  const business = String(p.business?.name || '').trim()
  const educations = Array.isArray(p.educations)
    ? p.educations.map((e) => [e?.school?.name, e?.major?.name].map((s) => String(s || '').trim()).filter(Boolean).join('·')).filter(Boolean)
    : []
  const employments = Array.isArray(p.employments)
    ? p.employments.map((e) => [e?.company?.name, e?.job?.name].map((s) => String(s || '').trim()).filter(Boolean).join('·')).filter(Boolean)
    : []
  const badgeTitle = cleanHtml(p.badge_v2?.title || '', 120)

  const member = {
    id: String(p.id || ''),
    urlToken: p.url_token || token,
    name: p.name || token,
    headline: cleanHtml(p.headline || '', 300),
    description: cleanHtml(p.description || '', 1000),
    ...(genderLabel ? { gender: genderLabel } : {}),
    ...(ipInfo ? { ipInfo } : {}),
    ...(badgeTitle ? { badgeTitle } : {}),
    ...(locations.length ? { locations } : {}),
    ...(business ? { business } : {}),
    ...(educations.length ? { educations } : {}),
    ...(employments.length ? { employments } : {}),
    isOrg: Boolean(p.is_org),
    isFollowing: Boolean(p.is_following),
    isFollowed: Boolean(p.is_followed),
    isBlocking: Boolean(p.is_blocking),
    followerCount: Number(p.follower_count || 0),
    followingCount: Number(p.following_count || 0),
    answerCount: Number(p.answer_count || 0),
    articlesCount: Number(p.articles_count || 0),
    voteupCount: Number(p.voteup_count || 0),
    favoritedCount: Number(p.favorited_count || 0),
    url: `${ORIGIN}/${p.is_org ? 'org' : 'people'}/${p.url_token || token}`,
  }

  const includeImages = resolveImageMode(undefined, readSettings()) !== 'off'
  const profileReferer = { Referer: `${ORIGIN}/people/${encodeURIComponent(token)}` }
  const isSelf = Boolean(acc.urlToken && acc.urlToken.toLowerCase() === member.urlToken.toLowerCase())

  if (lt) {
    await jitterDelay(250, 500)
    const encTok = encodeURIComponent(member.urlToken || token)
    const wrapPage = (items, paging, extra = {}) => {
      const totals = paging?.totals !== undefined ? Number(paging.totals) : undefined
      const nextOffRaw = !paging?.is_end ? extractNextOffsetFromUrl(paging?.next) : null
      const nextOffParsed = nextOffRaw !== null && /^\d+$/.test(nextOffRaw) ? Number(nextOffRaw) : null
      const validServerNext = nextOffParsed !== null && nextOffParsed > safeOffset ? nextOffParsed : null
      const isEnd = Boolean(paging?.is_end || (items.length === 0 && validServerNext === null))
      return {
        member,
        listType: lt,
        offset: safeOffset,
        limit: safeLimit,
        count: items.length,
        ...(totals !== undefined ? { totals } : {}),
        isEnd,
        nextOffset: isEnd ? null : (validServerNext !== null ? validServerNext : safeOffset + items.length),
        items,
        ...extra,
      }
    }

    if (lt === 'pins') {
      const res = await zhihuFetchJson(`${ORIGIN}/api/v4/members/${encTok}/pins?limit=${safeLimit}&offset=${safeOffset}`, { account: acc, extraHeaders: profileReferer })
      const items = (res?.data || []).map((row) => {
        const rawPinParts = Array.isArray(row?.content)
          ? formatPinSegments(row.content)
          : String(row?.content_html || row?.content || row?.excerpt_title || '')
        const parsedPin = extractHtmlWithImages(rawPinParts, { maxLen: itemMaxChars, includeImages: false })
        const imgs = includeImages ? extractPinImages(row) : []
        const ts = Number(row?.created || row?.updated || 0)
        return {
          type: 'pin',
          id: String(row?.id || ''),
          text: parsedPin.text,
          likeCount: Number(row?.like_count || 0),
          repinCount: Number(row?.repin_count || 0),
          commentCount: Number(row?.comment_count || 0),
          ...(ts ? { createdTime: new Date(ts * 1000).toISOString() } : {}),
          url: `${ORIGIN}/pin/${row?.id || ''}`,
          ...buildImageFields(imgs, 6, imgs.length),
        }
      })
      return wrapPage(items, res?.paging)
    }

    if (lt === 'followees' || lt === 'followers') {
      // 注意：www /api/v4/members/{token}/followers 易触发 40362，/followees 对部分大号会静默吐空；
      // api.zhihu.com/people/{hashId}/{followees|followers} 两项均稳定返回完整数据，但不理会 limit（固定返 20），需本地按 safeLimit 截断并精准计算 isEnd/nextOffset。
      const url = `${API_ORIGIN}/people/${encodeURIComponent(member.id)}/${lt}?limit=${safeLimit}&offset=${safeOffset}`
      const res = await zhihuFetchJson(url, { account: acc, extraHeaders: profileReferer })
      const rawRows = Array.isArray(res?.data) ? res.data : []
      const sliced = rawRows.slice(0, safeLimit)
      const items = sliced.map((u) => {
        const ut = String(u?.url_token || '')
        return {
          id: String(u?.id || ''),
          urlToken: ut,
          name: cleanHtml(u?.name || '', 120),
          headline: cleanHtml(u?.headline || '', 240),
          isOrg: Boolean(u?.is_org),
          isFollowing: Boolean(u?.is_following),
          isFollowed: Boolean(u?.is_followed),
          ...(u?.follower_count !== undefined ? { followerCount: Number(u.follower_count || 0) } : {}),
          ...(u?.answer_count !== undefined ? { answerCount: Number(u.answer_count || 0) } : {}),
          ...(ut ? { url: `${ORIGIN}/${u?.is_org ? 'org' : 'people'}/${ut}` } : {}),
        }
      })
      const totals = res?.paging?.totals !== undefined ? Number(res.paging.totals) : undefined
      const isEnd = rawRows.length === 0 || (
        totals !== undefined
          ? safeOffset + items.length >= totals
          : (Boolean(res?.paging?.is_end) && rawRows.length <= safeLimit)
      )
      return {
        member,
        listType: lt,
        offset: safeOffset,
        limit: safeLimit,
        count: items.length,
        ...(totals !== undefined ? { totals } : {}),
        isEnd,
        nextOffset: isEnd ? null : safeOffset + items.length,
        items,
      }
    }

    if (lt === 'following_columns') {
      const colInclude = encodeURIComponent('data[*].intro,followers,articles_count,voteup_count,items_count,updated')
      const res = await zhihuFetchJson(`${ORIGIN}/api/v4/members/${encTok}/following-columns?include=${colInclude}&limit=${safeLimit}&offset=${safeOffset}`, { account: acc, extraHeaders: profileReferer })
      const items = (res?.data || []).map((c) => ({
        id: String(c?.id || ''),
        title: cleanHtml(c?.title || '', 150),
        ...(c?.intro ? { intro: cleanHtml(c.intro, 300) } : {}),
        author: c?.author?.name || '',
        ...extractAuthorMeta(c?.author),
        articlesCount: Number(c?.articles_count ?? c?.items_count ?? 0),
        followers: Number(c?.followers ?? 0),
        voteupCount: Number(c?.voteup_count ?? 0),
        updatedTime: c?.updated ? new Date(Number(c.updated) * 1000).toISOString() : '',
        url: `${ORIGIN}/column/${c?.id || ''}`,
      }))
      return wrapPage(items, res?.paging)
    }

    if (lt === 'following_questions') {
      const res = await zhihuFetchJson(`${ORIGIN}/api/v4/members/${encTok}/following-questions?limit=${safeLimit}&offset=${safeOffset}`, { account: acc, extraHeaders: profileReferer })
      const items = (res?.data || []).map((q) => {
        const qid = String(q?.id || '')
        return {
          id: qid,
          title: cleanHtml(q?.title || '', 200),
          questionType: q?.question_type || 'normal',
          updatedTime: q?.updated_time ? new Date(Number(q.updated_time) * 1000).toISOString() : '',
          url: qid ? `${ORIGIN}/question/${qid}` : '',
        }
      })
      return wrapPage(items, res?.paging)
    }

    if (lt === 'following_favlists') {
      const favInclude = encodeURIComponent('data[*].updated_time,answer_count,item_count,follower_count,creator,description,is_public')
      const res = await zhihuFetchJson(`${ORIGIN}/api/v4/members/${encTok}/following-favlists?include=${favInclude}&limit=${safeLimit}&offset=${safeOffset}`, { account: acc, extraHeaders: profileReferer })
      const items = (res?.data || []).map((c) => ({
        id: String(c?.id || ''),
        title: cleanHtml(c?.title || '', 150),
        description: cleanHtml(c?.description || '', 300),
        creator: c?.creator?.name || '',
        ...(c?.creator?.url_token ? { creatorUrlToken: String(c.creator.url_token) } : {}),
        isPublic: Boolean(c?.is_public),
        itemCount: Number(c?.item_count ?? c?.answer_count ?? 0),
        followerCount: Number(c?.follower_count ?? 0),
        updatedTime: c?.updated_time ? new Date(Number(c.updated_time) * 1000).toISOString() : '',
        url: `${ORIGIN}/collection/${c?.id || ''}`,
      }))
      return wrapPage(items, res?.paging)
    }

    if (lt === 'included_articles') {
      const res = await zhihuFetchJson(`${ORIGIN}/api/v4/members/${encTok}/included-articles?limit=${safeLimit}&offset=${safeOffset}`, { account: acc, extraHeaders: profileReferer })
      const items = (res?.data || []).map((a) => ({
        id: String(a?.id || ''),
        title: cleanHtml(a?.title || '', 200),
        voteupCount: Number(a?.voteup_count || 0),
        commentCount: Number(a?.comment_count || 0),
        excerpt: cleanHtml(a?.excerpt || '', 500),
        url: a?.id ? `${ZHUANLAN}/p/${a.id}` : '',
      }))
      return wrapPage(items, res?.paging, { note: '仅包含普通专栏收录文章，盐言故事不入此列表。' })
    }

    if (lt === 'column_contributions') {
      const colInc = encodeURIComponent('data[*].column.title,intro,followers,articles_count,items_count,updated,author')
      const res = await zhihuFetchJson(`${ORIGIN}/api/v4/members/${encTok}/column-contributions?include=${colInc}&limit=${safeLimit}&offset=${safeOffset}`, { account: acc, extraHeaders: profileReferer })
      const items = (res?.data || []).map((row) => {
        const c = row?.column || {}
        const cid = String(c.id || '')
        return {
          id: cid,
          title: cleanHtml(c.title || '', 150),
          ...(c.intro ? { intro: cleanHtml(c.intro, 300) } : {}),
          author: c.author?.name || '',
          ...extractAuthorMeta(c.author),
          contributionsCount: Number(row?.contributions_count ?? 0),
          itemsCount: Number(c.items_count ?? c.articles_count ?? 0),
          articlesCount: Number(c.articles_count ?? 0),
          followers: Number(c.followers ?? 0),
          updatedTime: c.updated ? new Date(Number(c.updated) * 1000).toISOString() : '',
          url: cid ? `${ORIGIN}/column/${cid}` : '',
        }
      }).filter((x) => x.id)
      return wrapPage(items, res?.paging, { note: '展示该用户创建或投稿的专栏；读取某专栏内文章可用 zhihu_read(mode="evaluate", target=专栏链接)。未收入专栏的散篇仍受 10003 限制。' })
    }

    if (lt === 'published_articles') {
      if (!isSelf) {
        throw new ZhihuError('UNSUPPORTED', '知乎网页端 /members/{token}/articles 当前返回 10003 参数限制，仅支持查询本人账号已发布专栏文章。')
      }
      const res = await zhihuFetchJson(
        `${ORIGIN}/api/v4/creators/creations/v2/article?limit=${safeLimit}&offset=${safeOffset}&status=published`,
        { account: acc, extraHeaders: { Referer: `${ORIGIN}/creator/manage/creation/article` } }
      )
      const items = (res?.data || []).map((row) => {
        const d = row?.data || row
        const r = row?.reaction || d?.reaction || {}
        const oid = String(d?.id || '')
        const ts = Number(d?.created_time || d?.updated_time || 0)
        return {
          type: 'article',
          id: oid,
          title: cleanHtml(d?.title || '', 200),
          excerpt: cleanHtml(d?.excerpt || '', 500),
          readCount: Number(r.read_count ?? 0),
          voteupCount: Number(r.vote_up_count ?? 0),
          likeCount: Number(r.like_count ?? 0),
          collectCount: Number(r.collect_count ?? 0),
          commentCount: Number(r.comment_count ?? 0),
          reviewingCommentCount: Number(r.reviewing_comment_count ?? 0),
          ...(ts ? { createdTime: new Date(ts * 1000).toISOString() } : {}),
          url: oid ? `${ZHUANLAN}/p/${oid}` : '',
        }
      })
      return wrapPage(items, res?.paging)
    }
  }

  if (kw) {
    if (!member.id) {
      throw new ZhihuError('NOT_FOUND', `未能获取用户「${member.name}」的 hash id，无法执行用户内检索`)
    }
    await jitterDelay(300, 600)
    const searchUrl = `${ORIGIN}/api/v4/search_v3?t=general&q=${encodeURIComponent(kw)}&search_source=Normal&offset=${safeOffset}&limit=${safeLimit}&restricted_scene=member&restricted_field=member_hash_id&restricted_value=${encodeURIComponent(member.id)}`
    const searchRes = await zhihuFetchJson(searchUrl, { account: acc, extraHeaders: profileReferer })
    const rawRows = Array.isArray(searchRes?.data) ? searchRes.data : []
    const memberTokenLower = String(member.urlToken || '').trim().toLowerCase()
    const items = []
    for (const row of rawRows) {
      const obj = row?.object
      if (!obj) continue
      const oType = String(obj.type || '').toLowerCase()
      if (!['answer', 'article', 'question', 'pin', 'pin_general'].includes(oType)) continue
      const authorToken = String(obj.author?.url_token || '').trim().toLowerCase()
      if (authorToken && memberTokenLower && authorToken !== memberTokenLower) continue
      const id = String(obj.id || '')
      const qid = String(obj.question?.id || '')
      const normType = oType === 'pin_general' ? 'pin' : oType
      const snippetMax = Math.min(itemMaxChars, 1500)
      const parsed = extractHtmlWithImages(obj.content || obj.excerpt || obj.excerpt_title || '', { maxLen: snippetMax, includeImages: false })
      const ts = Number(obj.created_time || obj.created || obj.updated_time || 0)
      const url = normType === 'answer' && qid
        ? `${ORIGIN}/question/${qid}/answer/${id}`
        : (normType === 'article' ? `${ZHUANLAN}/p/${id}` : (normType === 'pin' ? `${ORIGIN}/pin/${id}` : `${ORIGIN}/question/${id}`))
      items.push({
        type: normType,
        id,
        title: cleanHtml(obj.question?.name || obj.question?.title || obj.title || obj.excerpt_title || '', 200),
        voteupCount: Number(obj.voteup_count ?? obj.like_count ?? 0),
        commentCount: Number(obj.comment_count || 0),
        ...(ts ? { createdTime: new Date(ts * 1000).toISOString() } : {}),
        url,
        excerpt: parsed.text,
      })
    }
    const nextOffRaw = !searchRes?.paging?.is_end ? extractNextOffsetFromUrl(searchRes?.paging?.next) : null
    const isEnd = Boolean(searchRes?.paging?.is_end || rawRows.length === 0)
    const nextOffset = isEnd ? null : (nextOffRaw !== null && /^\d+$/.test(nextOffRaw) ? Number(nextOffRaw) : safeOffset + rawRows.length)
    return {
      member,
      mode: 'member_search',
      keyword: kw,
      offset: safeOffset,
      limit: safeLimit,
      count: items.length,
      isEnd,
      nextOffset,
      items,
      note: '走知乎原生“搜 TA”接口（restricted_scene=member），混合返回回答/文章/想法/问题；服务端忽略 sort 与 t=article，单页上限 20。',
    }
  }

  // 1. 拉取主页真实动态流（/api/v3/moments/{token}/activities 无视 limit、固定每页 ~7-9 条，按 paging.next 最多翻 3 页并按 safeLimit 严格截断）
  const activities = []
  let activitiesNextCursor = null
  const seenActKeys = new Set()
  try {
    const baseActPrefix = `${ORIGIN}/api/v3/moments/${encodeURIComponent(token)}/activities`
    const rawActCursor = normalizeZhihuApiUrl(cursor)
    const compactActCur = String(cursor || '').trim().match(/^(\d+)\|(\d+)$/)
    let actUrl = ''
    if (rawActCursor && rawActCursor.startsWith(baseActPrefix)) {
      actUrl = rawActCursor
    } else if (compactActCur) {
      actUrl = `${baseActPrefix}?offset=${compactActCur[1]}&page_num=${compactActCur[2]}`
    } else {
      actUrl = `${baseActPrefix}?limit=${safeLimit}&desktop=true`
    }

    let lastPageTruncated = false
    let nextActRawUrl = ''
    for (let page = 0; page < 3 && activities.length < safeLimit && actUrl; page++) {
      await jitterDelay(page === 0 ? 500 : 300, page === 0 ? 950 : 550)
      const actRes = await zhihuFetchJson(actUrl, { account: acc, extraHeaders: profileReferer })
      const rows = Array.isArray(actRes?.data) ? actRes.data : []
      if (!rows.length) {
        nextActRawUrl = ''
        break
      }
      lastPageTruncated = false
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i]
        const t = row?.target
        if (!t) continue
        const tid = String(t.id || '')
        const actKey = `${row.verb || ''}:${t.type || ''}:${tid}:${row.created_time || ''}`
        if (seenActKeys.has(actKey)) continue
        seenActKeys.add(actKey)
        const qid = String(t.question?.id || '')
        let rawHtml = ''
        if (t.type === 'pin') {
          rawHtml = Array.isArray(t.content) ? formatPinSegments(t.content) : (t.content_html || t.content || t.excerpt_title || '')
        } else {
          rawHtml = t.content || t.excerpt || ''
        }
        const isOriginalAct = ['MEMBER_ANSWER_QUESTION', 'MEMBER_CREATE_ARTICLE', 'MEMBER_CREATE_PIN', 'ANSWER_CREATE', 'ARTICLE_CREATE', 'PIN_CREATE'].includes(String(row.verb || ''))
        const actMaxLen = isOriginalAct ? itemMaxChars : Math.min(itemMaxChars, 200)
        const parsed = extractHtmlWithImages(rawHtml, { maxLen: actMaxLen, includeImages })
        const imgs = includeImages ? (parsed.images.length ? parsed.images : (t.type === 'pin' ? extractPinImages(t) : [])) : []
        activities.push({
          verb: row.verb || '',
          actionText: row.action_text || '',
          type: t.type || '',
          id: tid,
          title: cleanHtml(t.question?.title || t.title || t.excerpt_title || '', 200),
          author: t.author?.name || '',
          ...extractAuthorMeta(t.author),
          voteupCount: Number(t.voteup_count ?? t.like_count ?? 0),
          commentCount: Number(t.comment_count || 0),
          createdTime: row.created_time ? new Date(row.created_time * 1000).toISOString() : '',
          url: t.type === 'answer' && qid ? `${ORIGIN}/question/${qid}/answer/${tid}` : (t.type === 'article' ? `${ZHUANLAN}/p/${tid}` : (t.type === 'pin' ? `${ORIGIN}/pin/${tid}` : (t.url || ''))),
          content: parsed.text,
          ...buildImageFields(imgs, 6, parsed.totalImages),
        })
        if (activities.length >= safeLimit) {
          if (i < rows.length - 1) lastPageTruncated = true
          break
        }
      }
      nextActRawUrl = !actRes?.paging?.is_end && actRes?.paging?.next ? normalizeZhihuApiUrl(actRes.paging.next) : ''
      actUrl = nextActRawUrl
    }
    if (!lastPageTruncated && nextActRawUrl) {
      try {
        const nu = new URL(nextActRawUrl)
        const off = nu.searchParams.get('offset') || ''
        const pn = nu.searchParams.get('page_num') || ''
        activitiesNextCursor = (off && pn) ? `${off}|${pn}` : nextActRawUrl
      } catch {
        activitiesNextCursor = nextActRawUrl
      }
    }
  } catch (err) {
    if (isFatalZhihuError(err)) throw err
  }

  // 2. 汇集该答主的原创作品：本人账号直读创作者中心，他人账号优先复用已返回动态里的原创内容并用 search_v3 补齐历史高赞作品
  const works = []
  const seenWorkIds = new Set()

  if (isSelf) {
    try {
      await jitterDelay(500, 950)
      const creatorUrl = `${ORIGIN}/api/v4/creators/creations/v2/answer?limit=${safeLimit}&offset=${safeOffset}`
      const cRes = await zhihuFetchJson(creatorUrl, { account: acc, extraHeaders: { Referer: `${ORIGIN}/creator/manage/creation/answer` } })
      for (const row of cRes?.data || []) {
        const d = row?.data || row
        const r = row?.reaction || d?.reaction || {}
        const oid = String(d?.id || '')
        const qid = String(d?.question_id || d?.question?.id || '')
        if (!oid || seenWorkIds.has(oid)) continue
        seenWorkIds.add(oid)
        const ts = Number(d?.created_time || d?.updated_time || 0)
        works.push({
          type: 'answer',
          id: oid,
          title: cleanHtml(d?.title || d?.question?.title || '', 200),
          readCount: Number(r.read_count ?? 0),
          voteupCount: Number(r.vote_up_count ?? d?.voteup_count ?? 0),
          likeCount: Number(r.like_count ?? 0),
          collectCount: Number(r.collect_count ?? 0),
          commentCount: Number(r.comment_count ?? d?.comment_count ?? 0),
          ...(ts ? { createdTime: new Date(ts * 1000).toISOString() } : {}),
          isPaid: false,
          url: qid ? `${ORIGIN}/question/${qid}/answer/${oid}` : `${ORIGIN}/answer/${oid}`,
          content: cleanHtml(d?.excerpt || d?.content || '', itemMaxChars),
        })
        if (works.length >= safeLimit) break
      }
    } catch (err) {
      if (isFatalZhihuError(err)) throw err
    }
  } else {
    for (const act of activities) {
      if (!['MEMBER_ANSWER_QUESTION', 'MEMBER_CREATE_ARTICLE'].includes(act.verb)) continue
      if (!act.id || seenWorkIds.has(act.id)) continue
      seenWorkIds.add(act.id)
      // 同条目全文与图片已在 activities 中完整返回，works 里改为引用标记 + 短摘录避免上下文翻倍
      works.push({
        type: act.type,
        id: act.id,
        title: act.title,
        voteupCount: act.voteupCount,
        commentCount: act.commentCount,
        ...(act.createdTime ? { createdTime: act.createdTime } : {}),
        isPaid: false,
        url: act.url,
        refInActivities: true,
        ...(act.content ? { excerpt: `${act.content.slice(0, 120)}${act.content.length > 120 ? '…' : ''}` } : {}),
        ...(act.imageCount ? { imageCount: act.imageCount, ...(act.imagesTruncated ? { imagesTruncated: true } : {}) } : {}),
      })
      if (works.length >= safeLimit) break
    }
  }

  const isActPaging = Boolean(String(cursor || '').trim())
  if (!isActPaging && works.length < safeLimit && member.name && (member.answerCount > 0 || member.articlesCount > 0)) {
    try {
      await jitterDelay(600, 1100)
      const q = encodeURIComponent(member.name)
      const searchRes = await zhihuFetchJson(`${ORIGIN}/api/v4/search_v3?t=general&q=${q}&offset=${safeOffset}&limit=20`, { account: acc })
      const memberTokenLower = String(member.urlToken || '').trim().toLowerCase()
      for (const row of searchRes?.data || []) {
        const obj = row?.object
        if (!obj || !['answer', 'article'].includes(obj.type)) continue
        const authorToken = String(obj.author?.url_token || '').trim().toLowerCase()
        const authorName = cleanHtml(obj.author?.name || '', 120)
        // 有 url_token 时严格按 url_token 匹配，防止同名其他用户的回答被算到目标答主头上
        const isSameAuthor = (authorToken && memberTokenLower)
          ? authorToken === memberTokenLower
          : Boolean(authorName && member.name && authorName === member.name)
        if (!isSameAuthor) continue
        const oid = String(obj.id || '')
        if (!oid || seenWorkIds.has(oid)) continue
        seenWorkIds.add(oid)
        const qid = String(obj.question?.id || '')
        const parsedObj = extractHtmlWithImages(obj.content || obj.excerpt || '', { maxLen: itemMaxChars, includeImages })
        const ts = Number(obj.created_time || obj.updated_time || 0)
        works.push({
          type: obj.type,
          id: oid,
          title: cleanHtml(obj.question?.name || obj.question?.title || obj.title || '', 200),
          voteupCount: Number(obj.voteup_count || 0),
          commentCount: Number(obj.comment_count || 0),
          ...(ts ? { createdTime: new Date(ts * 1000).toISOString() } : {}),
          isPaid: isPaidTarget(obj, row),
          url: obj.type === 'answer' && qid ? `${ORIGIN}/question/${qid}/answer/${oid}` : `${ZHUANLAN}/p/${oid}`,
          content: parsedObj.text,
          ...buildImageFields(parsedObj.images, 6, parsedObj.totalImages),
        })
        if (works.length >= safeLimit) break
      }
    } catch (err) {
      if (isFatalZhihuError(err)) throw err
    }
  }

  if (sort === 'created') {
    works.sort((a, b) => (Date.parse(b.createdTime || '') || 0) - (Date.parse(a.createdTime || '') || 0))
  } else {
    works.sort((a, b) => (Number(b.voteupCount) || 0) - (Number(a.voteupCount) || 0))
  }

  return {
    member,
    ...(otherCandidates.length ? { otherCandidates } : {}),
    sortBy: sort,
    activitiesCount: activities.length,
    ...(activitiesNextCursor ? { activitiesNextCursor } : {}),
    activities,
    worksCount: works.length,
    works,
    note: isSelf
      ? '主页动态走 /api/v3/moments/{token}/activities（单页固定 ~7-9 条，已支持多页补齐与 cursor 续翻），本人原创回答直读创作者中心接口。'
      : '主页动态走 /api/v3/moments/{token}/activities（单页固定 ~7-9 条，已支持多页补齐与 cursor 续翻）；因 /members/*/answers 返回 10003，原创作品由近期动态（refInActivities 去重）+ search_v3 补齐，高产答主下 sortBy="voteups" 可能偏近期而非全量历史最高赞。',
  }
}

// ─── Feature 10 (A5): 问题下回答列表（支持默认热度/最新排序与 cursor 翻页） ───
export async function fetchQuestionAnswers(input, { order = 'default', limit = 10, maxChars, cursor = '', includePaid = false } = {}) {
  const cfg = readSettings()
  const acc = requireActiveAccount()
  const rawInput = String(input || '').trim()
  if (!rawInput) throw new ZhihuError('BAD_INPUT', '请提供知乎问题链接或问题 ID')

  let qid = ''
  if (/^\d+$/.test(rawInput)) {
    qid = rawInput
  } else {
    const resolved = await resolveFinalUrl(rawInput, acc)
    const m = resolved.url.match(/\/question\/(\d+)/i)
    if (m) qid = m[1]
  }
  if (!qid) throw new ZhihuError('BAD_INPUT', `无法从输入中识别知乎问题 ID：${rawInput}`)

  const safeLimit = Math.max(1, Math.min(20, Math.trunc(Number(limit) || 10)))
  const itemMaxChars = Math.max(500, Math.min(100000, Number(maxChars) || cfg.hotMaxChars || 10000))
  const sortOrder = order === 'updated' || order === 'latest' ? 'updated' : 'default'

  let questionMeta = null
  const rawCursorInput = String(cursor || '').trim()
  const rawCursor = normalizeZhihuApiUrl(rawCursorInput)
  const compactCurMatch = rawCursorInput.match(/^([^|\s]+)\|(\d+)\|([^|\s]*)$/)
  let feedUrl = ''
  if (rawCursor && rawCursor.startsWith(`${ORIGIN}/api/v4/questions/${qid}/feeds`)) {
    feedUrl = rawCursor
  } else if (compactCurMatch) {
    const [, curVal, offVal, sidVal] = compactCurMatch
    const orderParam = sortOrder === 'updated' ? '&order=updated' : ''
    const sidParam = sidVal ? `&session_id=${encodeURIComponent(sidVal)}` : ''
    feedUrl = `${ORIGIN}/api/v4/questions/${qid}/feeds?include=data[*].target.content,excerpt,voteup_count,comment_count,author,created_time&limit=${safeLimit}&offset=${encodeURIComponent(offVal)}&cursor=${encodeURIComponent(curVal)}${sidParam}${orderParam}`
  } else {
    const q = await zhihuFetchJson(`${ORIGIN}/api/v4/questions/${qid}?include=detail,answer_count,follower_count`, { account: acc })
    questionMeta = {
      title: cleanHtml(q.title || '', 200),
      detail: cleanHtml(q.detail || '', 2000, { preserveLinks: true }),
      answerCount: Number(q.answer_count || 0),
      followerCount: Number(q.follower_count || 0),
    }
    await jitterDelay(600, 1100)
    const orderParam = sortOrder === 'updated' ? '&order=updated' : ''
    const cursorParam = rawCursor ? `&cursor=${encodeURIComponent(rawCursor)}` : ''
    feedUrl = `${ORIGIN}/api/v4/questions/${qid}/feeds?include=data[*].target.content,excerpt,voteup_count,comment_count,author,created_time&limit=${safeLimit}&offset=0${orderParam}${cursorParam}`
  }

  const f = await zhihuFetchJson(feedUrl, { account: acc, extraHeaders: { Referer: `${ORIGIN}/question/${qid}` } })
  const answers = []
  let skippedPaid = 0
  for (const row of f?.data || []) {
    const a = row?.target || row
    if (!a || a.type !== 'answer') continue
    const paid = isPaidTarget(a, row)
    if (paid && !includePaid) {
      skippedPaid++
      continue
    }
    if (!questionMeta && a.question?.title) {
      questionMeta = { title: cleanHtml(a.question.title, 200) }
    }
    const aid = String(a.id || '')
    const parsedAns = extractHtmlWithImages(a.content || a.excerpt || '', {
      maxLen: itemMaxChars,
      includeImages: resolveImageMode(undefined, cfg) !== 'off',
    })
    answers.push({
      answerId: aid,
      author: a.author?.name || '匿名用户',
      ...extractAuthorMeta(a.author),
      authorHeadline: a.author?.headline || '',
      voteupCount: Number(a.voteup_count || 0),
      commentCount: Number(a.comment_count || 0),
      createdTime: a.created_time ? new Date(a.created_time * 1000).toISOString() : '',
      isPaid: paid,
      url: `${ORIGIN}/question/${qid}/answer/${aid}`,
      content: parsedAns.text,
      ...buildImageFields(parsedAns.images, 6, parsedAns.totalImages),
    })
  }

  const isEnd = Boolean(f?.paging?.is_end || !f?.paging?.next || answers.length === 0 && (f?.data || []).length === 0)
  let compactNextCursor = null
  if (!isEnd && f?.paging?.next) {
    try {
      const nu = new URL(normalizeZhihuApiUrl(f.paging.next))
      const c = nu.searchParams.get('cursor') || ''
      const o = nu.searchParams.get('offset') || ''
      const s = nu.searchParams.get('session_id') || ''
      compactNextCursor = (c && o) ? `${c}|${o}|${s}` : (normalizeZhihuApiUrl(f.paging.next) || null)
    } catch {
      compactNextCursor = normalizeZhihuApiUrl(f?.paging?.next) || null
    }
  }
  return {
    questionId: qid,
    url: `${ORIGIN}/question/${qid}`,
    ...(questionMeta || {}),
    order: sortOrder,
    count: answers.length,
    skippedPaid,
    isEnd,
    nextCursor: compactNextCursor,
    answers,
  }
}

// ─── Feature 11 (A6): 读取当前账号关注动态流（/api/v3/moments） ───
export async function fetchFollowMoments({ limit = 10, cursor = '', fetchFull = true, maxChars } = {}) {
  const cfg = readSettings()
  const acc = requireActiveAccount()
  const safeLimit = Math.max(1, Math.min(20, Math.trunc(Number(limit) || 10)))
  const itemMaxChars = Math.max(200, Math.min(100000, Number(maxChars) || cfg.homeMaxChars || 10000))
  const rawCursor = normalizeZhihuApiUrl(cursor)
  let nextUrl = (rawCursor && rawCursor.startsWith(`${ORIGIN}/api/v3/moments`))
    ? rawCursor
    : `${ORIGIN}/api/v3/moments?limit=${safeLimit}&desktop=true`

  const items = []
  const seen = new Set()
  let skippedPaidOrAd = 0
  let lastPaging = null
  const includeImages = resolveImageMode(undefined, cfg) !== 'off'

  for (let page = 0; page < 3 && items.length < safeLimit && nextUrl; page++) {
    if (page > 0) await jitterDelay(220, 420)
    const data = await zhihuFetchJson(nextUrl, { account: acc, extraHeaders: { Referer: `${ORIGIN}/follow` } })
    lastPaging = data?.paging || null
    const rows = Array.isArray(data?.data) ? data.data : []
    if (!rows.length) {
      nextUrl = ''
      break
    }

    for (const row of rows) {
      if (row?.type !== 'feed') {
        skippedPaidOrAd++
        continue
      }
      const t = row?.target
      if (!t || !['answer', 'article', 'pin', 'question'].includes(t.type) || isPaidTarget(t, row)) {
        skippedPaidOrAd++
        continue
      }
      const id = String(t.id || '')
      const dedupKey = `${t.type}:${id}`
      if (!id || seen.has(dedupKey)) continue
      seen.add(dedupKey)

      const qid = String(t.question?.id || '')
      let rawHtml = ''
      if (t.type === 'pin') {
        rawHtml = t.content_html || (Array.isArray(t.content) ? t.content.map((x) => x.content || (x.url ? `[链接:${x.url}]` : '')).join('\n') : (t.content || t.excerpt_title || ''))
      } else {
        rawHtml = t.content || t.excerpt || ''
      }
      let finalHtml = rawHtml
      const needsFull = fetchFull && (t.type === 'answer' || t.type === 'article') && (!t.content || String(t.content).length < 120) && items.length < safeLimit
      if (needsFull && id) {
        try {
          await jitterDelay(650, 1250)
          if (t.type === 'answer') {
            const full = await zhihuFetchJson(`${ORIGIN}/api/v4/answers/${id}?include=content,voteup_count,comment_count,author`, { account: acc })
            if (full?.content) finalHtml = full.content
          } else {
            const full = await fetchArticleJson(id, acc)
            if (full?.content) finalHtml = full.content
          }
        } catch (err) {
          if (err instanceof ZhihuError && ['RISK_CONTROL', 'LOGIN_REQUIRED', 'RATE_LIMITED'].includes(err.code)) throw err
        }
      }
      const parsedItem = extractHtmlWithImages(finalHtml, { maxLen: itemMaxChars, includeImages })
      const itemImages = includeImages
        ? (parsedItem.images.length ? parsedItem.images : (t.type === 'pin' ? extractPinImages(t) : []))
        : []

      const webUrl = t.type === 'answer' && qid
        ? `${ORIGIN}/question/${qid}/answer/${id}`
        : (t.type === 'article' ? `${ZHUANLAN}/p/${id}` : (t.type === 'pin' ? `${ORIGIN}/pin/${id}` : `${ORIGIN}/question/${id}`))

      items.push({
        index: items.length + 1,
        actionText: row.action_text || '',
        verb: row.verb || '',
        actors: (row.actors || []).map((a) => a.name).filter(Boolean),
        type: t.type,
        id,
        title: cleanHtml(t.question?.title || t.title || t.excerpt_title || '', 200),
        author: t.author?.name || '匿名用户',
        ...extractAuthorMeta(t.author),
        voteupCount: Number(t.voteup_count ?? t.like_count ?? 0),
        commentCount: Number(t.comment_count || 0),
        createdTime: row.created_time ? new Date(row.created_time * 1000).toISOString() : '',
        url: webUrl,
        content: parsedItem.text,
        ...buildImageFields(itemImages, 8, parsedItem.totalImages),
      })
      if (items.length >= safeLimit) break
    }
    nextUrl = lastPaging?.is_end || !lastPaging?.next ? '' : normalizeZhihuApiUrl(lastPaging.next)
  }

  const isEnd = Boolean(!nextUrl || lastPaging?.is_end)
  return {
    account: acc.name,
    count: items.length,
    skippedPaidOrAd,
    isEnd,
    nextCursor: isEnd ? null : (nextUrl || null),
    items,
  }
}

// ─── Feature 12: 通知与评论收件箱（评论回复、回答邀请、赞同感谢、新关注） ───
function extractNextOffsetFromUrl(nextUrl) {
  if (!nextUrl) return null
  try {
    const u = new URL(String(nextUrl).replace(/^http:/i, 'https:'), ORIGIN)
    const off = u.searchParams.get('offset')
    return off ? String(off) : null
  } catch {
    return null
  }
}

function formatV2Notification(row) {
  const t = row?.target || {}
  const actors = (row?.content?.actors || []).map((a) => ({
    name: a.name || '',
    urlToken: a.url_token || '',
  })).filter((a) => a.name)
  const base = {
    id: String(row?.id || ''),
    isRead: Boolean(row?.is_read),
    createdTime: row?.create_time ? new Date(row.create_time * 1000).toISOString() : '',
    verb: String(row?.content?.verb || '').trim(),
    mergeCount: Number(row?.merge_count || 1),
    actors,
    targetType: t.type || '',
  }

  if (t.type === 'comment') {
    const parent = t.target || {}
    const qid = String(parent.question?.id || '')
    const pid = String(parent.id || '')
    const parentUrl = parent.type === 'answer' && qid && pid
      ? `${ORIGIN}/question/${qid}/answer/${pid}`
      : (row?.content?.target?.link || (parent.type === 'article' && pid ? `${ZHUANLAN}/p/${pid}` : ''))
    return {
      ...base,
      category: 'comment',
      commentId: String(t.id || ''),
      replyRootId: t.reply_root_id ? String(t.reply_root_id) : '',
      allowReply: Boolean(t.allow_reply),
      author: t.author?.member?.name || actors[0]?.name || '匿名用户',
      authorUrlToken: t.author?.member?.url_token || actors[0]?.urlToken || '',
      commentContent: cleanHtml(t.content || row?.content?.extend?.text || '', 1500),
      resourceType: t.resource_type || parent.type || '',
      parentId: pid,
      parentTitle: cleanHtml(parent.question?.title || parent.title || row?.content?.target?.text || '', 200),
      parentAuthor: parent.author?.name || '',
      parentExcerpt: cleanHtml(parent.excerpt || '', 400),
      parentUrl,
    }
  }

  if (t.type === 'question') {
    const qid = String(t.id || '')
    return {
      ...base,
      category: 'invite',
      questionId: qid,
      title: cleanHtml(t.title || row?.content?.target?.text || '', 200),
      url: qid ? `${ORIGIN}/question/${qid}` : (row?.content?.target?.link || ''),
    }
  }

  return {
    ...base,
    category: 'other',
    title: cleanHtml(row?.content?.target?.text || t.title || t.question?.title || '', 200),
    excerpt: cleanHtml(row?.content?.extend?.text || t.content || t.excerpt || '', 500),
    url: row?.content?.target?.link || '',
  }
}

export async function fetchNotifications({ category = 'comments', limit = 15, offset = '', unreadOnly = false } = {}) {
  const acc = requireActiveAccount()
  const cat = ['all', 'comments', 'invites', 'likes', 'follows', 'summary'].includes(category) ? category : 'comments'
  const safeLimit = Math.max(1, Math.min(20, Math.trunc(Number(limit) || 15)))
  const offParam = offset ? `&offset=${encodeURIComponent(String(offset))}` : ''
  const refererHeaders = { Referer: `${ORIGIN}/notifications` }

  if (cat === 'summary') {
    const tl = await zhihuFetchJson(`${ORIGIN}/api/v4/notifications/v3/timeline?limit=10`, { account: acc, extraHeaders: refererHeaders })
    const entries = (tl?.data || []).map((e) => ({
      subtype: e.noti_subtype || '',
      title: cleanHtml(e.content?.title || e.detail_title || '', 80),
      latestText: cleanHtml(e.content?.text || '', 300),
      unreadCount: Number(e.unread_count || 0),
      isRead: Boolean(e.is_read),
      createdTime: e.created ? new Date(e.created * 1000).toISOString() : '',
    }))
    return { account: acc.name, category: 'summary', count: entries.length, entries }
  }

  if (cat === 'likes') {
    const data = await zhihuFetchJson(`${ORIGIN}/api/v4/notifications/v2/vote_thank?limit=${safeLimit}${offParam}`, { account: acc, extraHeaders: refererHeaders })
    let items = (data?.data || []).map(formatV2Notification)
    if (unreadOnly) items = items.filter((x) => !x.isRead)
    const isEnd = Boolean(data?.paging?.is_end || !data?.paging?.next)
    return {
      account: acc.name,
      category: 'likes',
      count: items.length,
      isEnd,
      nextOffset: isEnd ? null : extractNextOffsetFromUrl(data?.paging?.next),
      items,
    }
  }

  if (cat === 'follows') {
    const data = await zhihuFetchJson(`${ORIGIN}/api/v4/notifications/v3/timeline/entry/follow?limit=${safeLimit}${offParam}`, { account: acc, extraHeaders: refererHeaders })
    let items = (data?.data || []).map((row) => ({
      id: String(row.id || ''),
      isRead: Boolean(row.is_read),
      createdTime: row.created ? new Date(row.created * 1000).toISOString() : '',
      title: cleanHtml(row.content?.title || row.detail_title || '', 120),
      text: cleanHtml(row.content?.text || row.content?.sub_text || '', 300),
      targetLink: row.head?.target_link || row.content?.target_link || '',
    }))
    if (unreadOnly) items = items.filter((x) => !x.isRead)
    const isEnd = Boolean(data?.paging?.is_end || !data?.paging?.next)
    return {
      account: acc.name,
      category: 'follows',
      count: items.length,
      isEnd,
      nextOffset: isEnd ? null : extractNextOffsetFromUrl(data?.paging?.next),
      items,
    }
  }

  // comments / invites / all: 走已验证的 v2/default；comments 模式最多自动翻 3 页，防止被回答邀请淹没
  // 为避免返回整页 nextOffset 时跳过本页后半段消息，未过滤时直接按 safeLimit 拉取；过滤模式下扫完当前页再决定是否继续翻页
  const isFiltered = cat === 'comments' || cat === 'invites' || unreadOnly
  const maxPages = cat === 'comments' ? 3 : 1
  const pageSize = isFiltered ? 20 : safeLimit
  const collected = []
  let curUrl = `${ORIGIN}/api/v4/notifications/v2/default?limit=${pageSize}${offParam}`
  let lastPaging = null
  let pagesScanned = 0

  for (let p = 0; p < maxPages && collected.length < safeLimit && curUrl; p++) {
    if (p > 0) await jitterDelay(650, 1100)
    const data = await zhihuFetchJson(curUrl, { account: acc, extraHeaders: refererHeaders })
    pagesScanned++
    lastPaging = data?.paging || null
    for (const row of data?.data || []) {
      const formatted = formatV2Notification(row)
      if (unreadOnly && formatted.isRead) continue
      if (cat === 'comments' && formatted.category !== 'comment') continue
      if (cat === 'invites' && formatted.category !== 'invite') continue
      collected.push(formatted)
    }
    if (lastPaging?.is_end || !lastPaging?.next) {
      curUrl = ''
      break
    }
    curUrl = String(lastPaging.next).replace(/^http:/i, 'https:')
  }

  const isEnd = Boolean(!curUrl || lastPaging?.is_end)
  return {
    account: acc.name,
    category: cat,
    pagesScanned,
    count: collected.length,
    isEnd,
    nextOffset: isEnd ? null : extractNextOffsetFromUrl(lastPaging?.next),
    items: collected,
  }
}

export async function fetchReadHistory({ limit = 20, offset = 0 } = {}) {
  const acc = requireActiveAccount()
  const safeLimit = Math.max(1, Math.min(20, Math.trunc(Number(limit) || 20)))
  const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0))
  const data = await zhihuFetchJson(
    `${API_ORIGIN}/unify-consumption/read_history?offset=${safeOffset}&limit=${safeLimit}`,
    { account: acc }
  )
  const items = (data?.data || []).map((row) => {
    const d = row?.data || {}
    const extra = d?.extra || {}
    const readTs = Number(extra.read_time || 0)
    const matrixText = Array.isArray(d?.matrix) ? d.matrix.map((m) => m?.data?.text || '').filter(Boolean).join(' · ') : ''
    return {
      type: String(extra.content_type || ''),
      id: String(extra.content_token || ''),
      title: cleanHtml(d?.header?.title || '', 200),
      author: cleanHtml(d?.content?.author_name || '', 120),
      summary: cleanHtml(d?.content?.summary || '', 500),
      ...(matrixText ? { stats: matrixText } : {}),
      ...(readTs ? { readTime: new Date(readTs * 1000).toISOString() } : {}),
      url: stripUrlQuery(d?.action?.url || ''),
    }
  }).filter((x) => x.title || x.url)
  const totals = data?.paging?.totals !== undefined ? Number(data.paging.totals) : undefined
  const isEnd = Boolean(data?.paging?.is_end || items.length === 0)
  return {
    account: acc.name,
    source: 'history',
    offset: safeOffset,
    limit: safeLimit,
    count: items.length,
    ...(totals !== undefined ? { totals } : {}),
    isEnd,
    nextOffset: isEnd ? null : safeOffset + items.length,
    items,
  }
}

export async function fetchHotSearch({ limit = 20 } = {}) {
  const acc = requireActiveAccount()
  const safeLimit = Math.max(1, Math.min(30, Math.trunc(Number(limit) || 20)))
  const data = await zhihuFetchJson(`${ORIGIN}/api/v4/search/hot_search`, { account: acc })
  const list = Array.isArray(data?.hot_search_queries)
    ? data.hot_search_queries
    : (Array.isArray(data?.top_search?.words) ? data.top_search.words : [])
  const items = list.slice(0, safeLimit).map((w, idx) => ({
    rank: idx + 1,
    query: String(w?.real_query || w?.query || w?.display_query || '').trim(),
    ...(w?.hot_show ? { heatText: String(w.hot_show) } : {}),
    ...(w?.hot !== undefined ? { heatScore: Number(w.hot || 0) } : (w?.heat_score !== undefined ? { heatScore: Number(w.heat_score || 0) } : {})),
    ...(w?.label ? { label: String(w.label) } : {}),
  })).filter((x) => x.query)
  return {
    source: 'hot_search',
    count: items.length,
    items,
  }
}

export async function fetchRecentFollowees() {
  const acc = requireActiveAccount()
  const data = await zhihuFetchJson(`${API_ORIGIN}/moments/recent?type=raw`, { account: acc })
  const items = (data?.data || []).map((row) => {
    const a = row?.actor || {}
    const ut = String(a.url_token || '')
    return {
      id: String(a.id || ''),
      urlToken: ut,
      name: cleanHtml(a.name || '', 120),
      headline: cleanHtml(a.headline || '', 240),
      unreadCount: Number(row?.unread_count || 0),
      ...(ut ? { url: `${ORIGIN}/${a.is_org ? 'org' : 'people'}/${ut}` } : {}),
    }
  }).filter((x) => x.name || x.urlToken)
  return {
    account: acc.name,
    source: 'recent_followees',
    totalUnreadCount: Number(data?.total_unread_count || 0),
    count: items.length,
    items,
  }
}

// ─── Feature 13: 代答存草稿（Markdown → 知乎富文本 HTML + 防覆盖保护） ───
function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function formatEmphasis(s) {
  let out = s
  out = out.replace(/\*\*([^\n*]+?)\*\*/g, '<b>$1</b>')
  out = out.replace(/(^|[^\w])__([^\n_]+?)__(?=[^\w]|$)/g, (m, pre, body) => (
    /^[A-Za-z0-9_]+$/.test(body) ? m : `${pre}<b>${body}</b>`
  ))
  out = out.replace(/(^|[^*])\*([^\n*]+?)\*(?!\*)/g, '$1<i>$2</i>')
  out = out.replace(/~~([^\n~]+?)~~/g, '<s>$1</s>')
  return out
}

function formatInlineMarkdown(raw) {
  const codeTokens = []
  const linkTokens = []
  let s = String(raw || '').replace(/`([^`\n]+)`/g, (_m, code) => {
    const idx = codeTokens.length
    codeTokens.push(`<code>${escapeHtml(code)}</code>`)
    return `\u0000CODE${idx}\u0000`
  })
  s = escapeHtml(s)
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))+)\)/g, (_m, label, url) => {
    const idx = linkTokens.length
    linkTokens.push(`<a href="${url}">${formatEmphasis(label)}</a>`)
    return `\u0000LINK${idx}\u0000`
  })
  s = formatEmphasis(s)
  s = s.replace(/\u0000LINK(\d+)\u0000/g, (_m, idx) => linkTokens[Number(idx)] || '')
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx) => codeTokens[Number(idx)] || '')
  return s
}

export function markdownToZhihuHtml(input, format = 'auto') {
  const text = String(input || '').replace(/\r\n?/g, '\n').trim()
  if (!text) return ''
  if (format === 'html' || (format === 'auto' && /^<(p|h[1-6]|blockquote|ul|ol|pre|div)\b/i.test(text))) {
    return text.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '').trim()
  }

  const lines = text.split('\n')
  const out = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }

    // Fenced code block
    const fence = line.match(/^```([A-Za-z0-9_+-]*)/)
    if (fence) {
      const lang = fence[1] || 'text'
      const codeLines = []
      i++
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      out.push(`<pre lang="${escapeHtml(lang)}"><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`)
      continue
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line.trim())) {
      out.push('<hr/>')
      i++
      continue
    }

    // Headings (知乎回答编辑器支持 h2 / h3)
    const hMatch = line.match(/^(#{1,6})\s+(.+)$/)
    if (hMatch) {
      const tag = hMatch[1].length <= 2 ? 'h2' : 'h3'
      out.push(`<${tag}>${formatInlineMarkdown(hMatch[2].trim())}</${tag}>`)
      i++
      continue
    }

    // Blockquote
    if (/^>\s?/.test(line)) {
      const quoteLines = []
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoteLines.push(formatInlineMarkdown(lines[i].replace(/^>\s?/, '')))
        i++
      }
      out.push(`<blockquote>${quoteLines.join('<br/>')}</blockquote>`)
      continue
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(`<li>${formatInlineMarkdown(lines[i].replace(/^\s*[-*+]\s+/, ''))}</li>`)
        i++
      }
      out.push(`<ul>${items.join('')}</ul>`)
      continue
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${formatInlineMarkdown(lines[i].replace(/^\s*\d+\.\s+/, ''))}</li>`)
        i++
      }
      out.push(`<ol>${items.join('')}</ol>`)
      continue
    }

    // Paragraph
    const paraLines = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^(-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i].trim())
    ) {
      paraLines.push(formatInlineMarkdown(lines[i]))
      i++
    }
    if (paraLines.length) out.push(`<p>${paraLines.join('<br/>')}</p>`)
  }

  return out.join('')
}

async function resolveQuestionId(input, acc) {
  const rawInput = String(input || '').trim()
  if (!rawInput) throw new ZhihuError('BAD_INPUT', '请提供知乎问题链接或问题 ID')
  if (/^\d+$/.test(rawInput)) return rawInput
  const resolved = await resolveFinalUrl(rawInput, acc)
  const m = resolved.url.match(/\/question\/(\d+)/i)
  if (m) return m[1]
  throw new ZhihuError('BAD_INPUT', `无法从输入中识别知乎问题 ID：${rawInput}`)
}

export async function manageAnswerDraft({ question, action = 'get', content = '', format = 'auto', mode = 'create_only', limit = 20, offset = 0 } = {}) {
  const acc = requireActiveAccount()
  const act = ['list', 'get', 'save', 'delete'].includes(action) ? action : (question ? 'get' : 'list')

  if (act === 'list') {
    const safeLimit = Math.max(1, Math.min(20, Math.trunc(Number(limit) || 20)))
    const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0))
    const raw = await zhihuFetchJson(`${API_ORIGIN}/drafts?limit=${safeLimit}&offset=${safeOffset}`, { account: acc })
    const drafts = (raw?.data || []).map((d) => {
      const qid = String(d?.question?.id || '')
      const updatedTs = Number(d?.updated_time || 0)
      const createdTs = Number(d?.created_time || 0)
      return {
        questionId: qid,
        questionTitle: cleanHtml(d?.question?.title || '', 200),
        wordCount: Number(d?.content_words || 0),
        excerpt: cleanHtml(d?.excerpt || d?.editable_content || d?.content || '', 300),
        updatedTime: updatedTs ? new Date(updatedTs * 1000).toISOString() : '',
        createdTime: createdTs ? new Date(createdTs * 1000).toISOString() : '',
        questionUrl: qid ? `${ORIGIN}/question/${qid}` : '',
      }
    })
    const totals = raw?.paging?.totals !== undefined ? Number(raw.paging.totals) : undefined
    const isEnd = Boolean(raw?.paging?.is_end || drafts.length === 0)
    return {
      kind: 'answer',
      action: 'list',
      offset: safeOffset,
      limit: safeLimit,
      count: drafts.length,
      ...(totals !== undefined ? { totals } : {}),
      isEnd,
      nextOffset: isEnd ? null : safeOffset + drafts.length,
      drafts,
    }
  }

  const qid = await resolveQuestionId(question, acc)
  const draftUrl = `${ORIGIN}/api/v4/questions/${qid}/draft`
  const questionUrl = `${ORIGIN}/question/${qid}`
  const refererHeaders = { Referer: questionUrl }

  const readCurrentDraft = async () => {
    const raw = await zhihuFetchJson(draftUrl, { account: acc, extraHeaders: refererHeaders })
    const html = String(raw?.editable_content || raw?.content || '').trim()
    const plain = cleanHtml(html, 0)
    const hasDraft = plain.length > 0 || html.length > 0
    return {
      hasDraft,
      contentHtml: html,
      contentText: cleanHtml(html, 8000),
      charLength: plain.length,
      updatedTime: raw?.updated_time ? new Date(raw.updated_time * 1000).toISOString() : '',
      createdTime: raw?.created_time ? new Date(raw.created_time * 1000).toISOString() : '',
    }
  }

  if (act === 'get') {
    const cur = await readCurrentDraft()
    return {
      action: 'get',
      questionId: qid,
      questionUrl,
      ...cur,
    }
  }

  if (act === 'delete') {
    const res = await zhihuFetchJson(draftUrl, { account: acc, method: 'DELETE', extraHeaders: refererHeaders, allowEmpty: true })
    return {
      action: 'delete',
      deleted: true,
      questionId: qid,
      questionUrl,
      response: res,
    }
  }

  // action === 'save'
  const newHtml = markdownToZhihuHtml(content, format)
  if (!newHtml) throw new ZhihuError('BAD_INPUT', '草稿正文不能为空')

  const saveMode = ['create_only', 'append', 'overwrite'].includes(mode) ? mode : 'create_only'
  const existing = await readCurrentDraft()

  if (existing.hasDraft && saveMode === 'create_only') {
    return {
      action: 'save',
      saved: false,
      conflict: true,
      questionId: qid,
      questionUrl,
      existingDraft: existing,
      hint: '该问题下已有未发布草稿，为防止覆盖你手写的内容已中止保存。请向用户确认后传入 mode: "overwrite"（覆盖）或 mode: "append"（追加到末尾）。',
    }
  }

  const finalHtml = existing.hasDraft && saveMode === 'append'
    ? `${existing.contentHtml}<hr/>${newHtml}`
    : newHtml

  await jitterDelay(650, 1150)
  const savedRes = await zhihuFetchJson(draftUrl, {
    account: acc,
    method: 'POST',
    body: { content: finalHtml, delta_time: 0 },
    extraHeaders: refererHeaders,
  })

  const savedPlain = cleanHtml(savedRes?.content || finalHtml, 0)
  return {
    action: 'save',
    saved: true,
    mode: saveMode,
    hadExistingDraft: existing.hasDraft,
    questionId: qid,
    questionUrl,
    draftCharLength: savedPlain.length,
    excerpt: cleanHtml(savedRes?.excerpt || savedPlain, 240),
    updatedTime: savedRes?.updated_time ? new Date(savedRes.updated_time * 1000).toISOString() : new Date().toISOString(),
    note: '草稿已安全保存到知乎（不会自动公开发布）。请打开 questionUrl 点击「写回答」审核并手动发布。',
  }
}

function resolveArticleDraftId(input) {
  const raw = String(input || '').trim()
  if (!raw) return ''
  if (/^\d+$/.test(raw)) return raw
  const m = raw.match(/\/p\/(\d+)/i)
  if (m) return m[1]
  throw new ZhihuError('BAD_INPUT', `无法从输入中识别专栏文章/草稿 ID：${raw}`)
}

function formatArticleDraftSnapshot(raw, idFallback = '') {
  const id = String(raw?.id || idFallback || '')
  const html = String(raw?.content || '').trim()
  const plain = cleanHtml(html, 0)
  const title = String(raw?.title || '').trim()
  const ts = Number(raw?.updated || raw?.updated_time || 0)
  const createdTs = Number(raw?.created || raw?.created_time || 0)
  return {
    articleId: id,
    editUrl: `${ZHUANLAN}/p/${id}/edit`,
    articleUrl: `${ZHUANLAN}/p/${id}`,
    state: String(raw?.state || 'draft'),
    title,
    hasContent: plain.length > 0 || html.length > 0,
    contentHtml: html,
    contentText: cleanHtml(html, 8000),
    charLength: plain.length,
    summary: String(raw?.summary || cleanHtml(html, 200) || '').trim(),
    updatedTime: ts ? new Date(ts * 1000).toISOString() : '',
    createdTime: createdTs ? new Date(createdTs * 1000).toISOString() : '',
  }
}

export async function manageArticleDraft({ action = 'list', articleId = '', title = '', content = '', format = 'auto', mode = 'create_only', limit = 20, offset = 0, status = 'draft' } = {}) {
  const acc = requireActiveAccount()
  const act = ['list', 'get', 'save', 'delete'].includes(action) ? action : 'list'
  const zlWriteHeaders = { Referer: `${ZHUANLAN}/write`, Origin: ZHUANLAN }
  const draftEditHeaders = (id) => ({ Referer: `${ZHUANLAN}/p/${id}/edit`, Origin: ZHUANLAN })

  const readDraftById = async (id) => {
    const raw = await zhihuFetchJson(`${ZHUANLAN}/api/articles/${id}/draft`, {
      account: acc,
      extraHeaders: draftEditHeaders(id),
    })
    return formatArticleDraftSnapshot(raw, id)
  }

  if (act === 'list') {
    const maxItems = Math.max(1, Math.min(20, Number(limit) || 20))
    const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0))
    const listStatus = String(status || 'draft').trim().toLowerCase() === 'published' ? 'published' : 'draft'
    if (listStatus === 'published') {
      const remote = await zhihuFetchJson(
        `${ORIGIN}/api/v4/creators/creations/v2/article?limit=${maxItems}&offset=${safeOffset}&status=published`,
        { account: acc, extraHeaders: { Referer: `${ORIGIN}/creator/manage/creation/article`, Origin: ORIGIN } }
      )
      const articles = (remote?.data || []).map((item) => {
        const d = item?.data || item
        const r = item?.reaction || d?.reaction || {}
        const id = String(d?.id || '')
        return {
          articleId: id,
          title: String(d?.title || '').trim(),
          summary: cleanHtml(d?.excerpt || d?.summary || '', 200),
          readCount: Number(r.read_count ?? 0),
          voteupCount: Number(r.vote_up_count ?? 0),
          likeCount: Number(r.like_count ?? 0),
          collectCount: Number(r.collect_count ?? 0),
          commentCount: Number(r.comment_count ?? 0),
          reviewingCommentCount: Number(r.reviewing_comment_count ?? 0),
          url: id ? `${ZHUANLAN}/p/${id}` : '',
          updatedTime: d?.updated_time ? new Date(Number(d.updated_time) * 1000).toISOString() : '',
          createdTime: d?.created_time ? new Date(Number(d.created_time) * 1000).toISOString() : '',
        }
      }).filter((x) => x.articleId)
      const totals = remote?.paging?.totals !== undefined ? Number(remote.paging.totals) : undefined
      const isEnd = Boolean(remote?.paging?.is_end || articles.length === 0)
      return {
        kind: 'article',
        action: 'list',
        status: 'published',
        offset: safeOffset,
        limit: maxItems,
        count: articles.length,
        ...(totals !== undefined ? { totals } : {}),
        isEnd,
        nextOffset: isEnd ? null : safeOffset + articles.length,
        articles,
      }
    }
    const merged = new Map()
    let remotePaging = null
    let remoteCount = 0

    try {
      const remote = await zhihuFetchJson(
        `${ORIGIN}/api/v4/creators/creations/v2/article?limit=${maxItems}&offset=${safeOffset}&status=draft`,
        { account: acc, extraHeaders: { Referer: `${ORIGIN}/creator/manage/creation/article`, Origin: ORIGIN } }
      )
      remotePaging = remote?.paging || null
      const remoteRows = Array.isArray(remote?.data) ? remote.data : []
      remoteCount = remoteRows.length
      for (const item of remoteRows) {
        const d = item?.data || item
        const id = String(d?.id || '')
        if (!id) continue
        merged.set(id, {
          articleId: id,
          title: String(d?.title || '').trim(),
          summary: cleanHtml(d?.excerpt || d?.summary || '', 200),
          editUrl: `${ZHUANLAN}/p/${id}/edit`,
          updatedTime: d?.updated_time ? new Date(Number(d.updated_time) * 1000).toISOString() : '',
          source: 'zhihu_creator',
        })
      }
    } catch (err) {
      if (isFatalZhihuError(err)) throw err
    }

    if (safeOffset === 0) {
      const tracked = readArticleDraftIndex(acc.id).slice(0, maxItems)
      let liveChecked = 0
      const MAX_LIVE_CHECK = 3
      for (let i = 0; i < tracked.length; i++) {
        const item = tracked[i]
        const id = String(item?.id || '')
        if (!id || merged.has(id)) continue
        if (liveChecked < MAX_LIVE_CHECK) {
          if (liveChecked > 0) await jitterDelay(250, 450)
          liveChecked++
          try {
            const live = await readDraftById(id)
            if (live.state && live.state !== 'draft') {
              removeArticleDraftIndex(acc.id, id)
              continue
            }
            upsertArticleDraftIndex(acc.id, {
              id,
              title: live.title,
              summary: live.summary,
              editUrl: live.editUrl,
              updatedTime: live.updatedTime,
            })
            merged.set(id, {
              articleId: id,
              title: live.title,
              summary: live.summary,
              charLength: live.charLength,
              editUrl: live.editUrl,
              updatedTime: live.updatedTime,
              source: 'plugin_tracked',
            })
          } catch (err) {
            if (isFatalZhihuError(err)) throw err
            if (err?.detail?.httpStatus === 404 || err?.detail?.httpStatus === 410) {
              removeArticleDraftIndex(acc.id, id)
            } else {
              merged.set(id, {
                articleId: id,
                title: item.title || '',
                summary: item.summary || '',
                editUrl: item.editUrl || `${ZHUANLAN}/p/${id}/edit`,
                updatedTime: item.updatedTime || '',
                source: 'plugin_cached',
              })
            }
          }
        } else {
          merged.set(id, {
            articleId: id,
            title: item.title || '',
            summary: item.summary || '',
            editUrl: item.editUrl || `${ZHUANLAN}/p/${id}/edit`,
            updatedTime: item.updatedTime || '',
            source: 'plugin_cached',
          })
        }
      }
    }

    const drafts = Array.from(merged.values()).slice(0, maxItems)
    const totals = remotePaging?.totals !== undefined ? Number(remotePaging.totals) : undefined
    const isEnd = remotePaging ? Boolean(remotePaging.is_end || remoteCount === 0) : true
    return {
      kind: 'article',
      action: 'list',
      status: 'draft',
      offset: safeOffset,
      limit: maxItems,
      count: drafts.length,
      ...(totals !== undefined ? { totals } : {}),
      isEnd,
      nextOffset: isEnd ? null : safeOffset + remoteCount,
      drafts,
      note: '知乎创作者后台接口不总是实时返回网页端新建的文章草稿；首页已合并本插件记录的草稿（最多实时抽查 3 条），若需操作网页端早先草稿可直接传入其 /p/<id>/edit 链接或 ID。',
    }
  }

  if (act === 'get') {
    const id = resolveArticleDraftId(articleId)
    if (!id) throw new ZhihuError('BAD_INPUT', '查看文章草稿需要传入 articleId 或 /p/<id>/edit 链接')
    const cur = await readDraftById(id)
    if (cur.state === 'draft') {
      upsertArticleDraftIndex(acc.id, {
        id,
        title: cur.title,
        summary: cur.summary,
        editUrl: cur.editUrl,
        updatedTime: cur.updatedTime,
      })
    }
    return { action: 'get', ...cur }
  }

  if (act === 'delete') {
    const id = resolveArticleDraftId(articleId)
    if (!id) throw new ZhihuError('BAD_INPUT', '删除文章草稿需要传入 articleId 或 /p/<id>/edit 链接')
    await zhihuFetchJson(`${ZHUANLAN}/api/articles/${id}/draft`, {
      account: acc,
      method: 'DELETE',
      extraHeaders: draftEditHeaders(id),
      allowEmpty: true,
    })
    removeArticleDraftIndex(acc.id, id)
    return {
      action: 'delete',
      deleted: true,
      articleId: id,
      editUrl: `${ZHUANLAN}/p/${id}/edit`,
    }
  }

  // action === 'save'
  const saveMode = ['create_only', 'append', 'overwrite', 'new'].includes(mode) ? mode : 'create_only'
  const titleTrimmed = String(title || '').trim()
  const hasNewContent = String(content || '').trim().length > 0
  const newHtml = hasNewContent ? markdownToZhihuHtml(content, format) : ''
  if (hasNewContent && !newHtml) throw new ZhihuError('BAD_INPUT', '草稿正文解析后为空')

  let targetId = articleId ? resolveArticleDraftId(articleId) : ''

  if (!targetId) {
    if (!titleTrimmed) throw new ZhihuError('BAD_INPUT', '新建专栏文章草稿请提供标题 title')
    if (!newHtml) throw new ZhihuError('BAD_INPUT', '新建专栏文章草稿请提供正文 content')
    if (saveMode !== 'new') {
      const normTitle = titleTrimmed.toLowerCase()
      const dup = readArticleDraftIndex(acc.id).find((item) => String(item?.title || '').trim().toLowerCase() === normTitle)
      if (dup?.id) {
        try {
          const liveDup = await readDraftById(dup.id)
          if (liveDup.state === 'draft') {
            if (saveMode === 'create_only') {
              return {
                action: 'save',
                saved: false,
                conflict: true,
                articleId: dup.id,
                editUrl: liveDup.editUrl,
                existingDraft: liveDup,
                hint: '草稿箱里已存在同名文章草稿，为避免重复创建或误覆盖已中止。请向用户确认：传入该 articleId 并指定 mode: \"overwrite\"（覆盖）或 mode: \"append\"（追加），或传入 mode: \"new\" 另建一篇新草稿。',
              }
            }
            targetId = dup.id
          }
        } catch (err) {
          if (isFatalZhihuError(err)) throw err
          if (err?.detail?.httpStatus === 404 || err?.detail?.httpStatus === 410) {
            removeArticleDraftIndex(acc.id, dup.id)
          }
        }
      }
    }
  }

  if (targetId) {
    const existing = await readDraftById(targetId)
    if ((existing.hasContent || existing.title) && saveMode === 'create_only') {
      return {
        action: 'save',
        saved: false,
        conflict: true,
        articleId: targetId,
        editUrl: existing.editUrl,
        existingDraft: existing,
        hint: '该文章草稿已有内容，为防止覆盖你手写的内容已中止保存。请向用户确认后传入 mode: \"overwrite\"（覆盖）或 mode: \"append\"（追加到末尾）。',
      }
    }
    const finalTitle = titleTrimmed || existing.title || '无标题草稿'
    const finalHtml = saveMode === 'append' && existing.contentHtml
      ? (newHtml ? `${existing.contentHtml}<hr/>${newHtml}` : existing.contentHtml)
      : (newHtml || existing.contentHtml)
    if (!finalHtml) throw new ZhihuError('BAD_INPUT', '文章草稿正文不能为空')

    await jitterDelay(650, 1150)
    await zhihuFetchJson(`${ZHUANLAN}/api/articles/${targetId}/draft`, {
      account: acc,
      method: 'PATCH',
      body: { title: finalTitle, content: finalHtml, delta_time: 1 },
      extraHeaders: draftEditHeaders(targetId),
      allowEmpty: true,
    })
    await jitterDelay(300, 500)
    const refreshed = await readDraftById(targetId)
    upsertArticleDraftIndex(acc.id, {
      id: targetId,
      title: refreshed.title || finalTitle,
      summary: refreshed.summary,
      editUrl: refreshed.editUrl,
      updatedTime: refreshed.updatedTime,
    })
    return {
      action: 'save',
      saved: true,
      created: false,
      mode: saveMode,
      articleId: targetId,
      editUrl: refreshed.editUrl,
      title: refreshed.title || finalTitle,
      draftCharLength: refreshed.charLength,
      summary: refreshed.summary,
      updatedTime: refreshed.updatedTime || new Date().toISOString(),
      note: '文章草稿已更新并保存到知乎（不会自动公开发布）。请打开 editUrl 审核并手动发布。',
    }
  }

  await jitterDelay(650, 1150)
  const createdRaw = await zhihuFetchJson(`${ZHUANLAN}/api/articles/drafts`, {
    account: acc,
    method: 'POST',
    body: { title: titleTrimmed, content: newHtml },
    extraHeaders: zlWriteHeaders,
  })
  const snap = formatArticleDraftSnapshot(createdRaw)
  if (!snap.articleId) throw new ZhihuError('HTTP_ERROR', '知乎未返回新创建的文章草稿 ID')
  upsertArticleDraftIndex(acc.id, {
    id: snap.articleId,
    title: snap.title || titleTrimmed,
    summary: snap.summary,
    editUrl: snap.editUrl,
    updatedTime: snap.updatedTime,
  })
  return {
    action: 'save',
    saved: true,
    created: true,
    mode: saveMode,
    articleId: snap.articleId,
    editUrl: snap.editUrl,
    title: snap.title || titleTrimmed,
    draftCharLength: snap.charLength,
    summary: snap.summary,
    updatedTime: snap.updatedTime || new Date().toISOString(),
    note: '新文章草稿已安全保存到知乎（不会自动公开发布）。请打开 editUrl 审核并手动发布。',
  }
}

// ─── QR Login & Desktop Browser Verification (CDP) Manager ───
const qrAttempts = new Map()
let latestQrAttemptId = ''

function pruneExpiredAttempts(maxAgeAfterExpireMs = 30 * 60 * 1000) {
  const now = Date.now()
  for (const [key, item] of qrAttempts.entries()) {
    const exp = Number(item?.expiresAt || 0)
    if (exp > 0 && now - exp > maxAgeAfterExpireMs && key !== latestQrAttemptId) {
      qrAttempts.delete(key)
    }
  }
}

export function getLatestQrAttempt() {
  if (!latestQrAttemptId) return null
  const a = qrAttempts.get(latestQrAttemptId) || null
  return a && a.kind === 'qr' ? a : null
}

function sanitizeAttempt(a) {
  if (!a) return null
  return {
    id: a.id,
    kind: a.kind || 'qr',
    accountId: a.accountId || '',
    status: a.status,
    message: a.message,
    link: a.link || '',
    qrDataUrl: a.qrDataUrl || '',
    riskUrl: a.riskUrl || '',
    expiresAt: a.expiresAt || 0,
    accountName: a.accountName || '',
    updatedAt: a.updatedAt || 0,
  }
}

export const DEFAULT_RISK_URL = `${ORIGIN}/account/unhuman?type=S6E3V1&need_login=true`

function normalizeRiskUrl(candidate, html = '') {
  const raw = String(candidate || '').trim()
  if (/^https?:\/\/[^/]*zhihu\.com\/account\/unhuman/i.test(raw)) return raw
  if (html) {
    const m = String(html).match(/https?:\/\/[^"'\\\s<>]*zhihu\.com\/account\/unhuman[^"'\\\s<>]*/i)
    if (m?.[0]) return m[0]
  }
  return DEFAULT_RISK_URL
}

export function getRiskVerificationUrl(accountId = '') {
  const { store } = readStoreSafe()
  const targetId = String(accountId || store.activeId || '')
  const acc = targetId ? store.accounts[targetId] : null
  const fromAcc = String(acc?.blocked?.redirect || '').trim()
  if (/^https?:\/\/[^/]*zhihu\.com\/account\/unhuman/i.test(fromAcc)) return fromAcc
  const latestQr = getLatestQrAttempt()
  const fromAttempt = String(latestQr?.riskUrl || '').trim()
  if (/^https?:\/\/[^/]*zhihu\.com\/account\/unhuman/i.test(fromAttempt)) return fromAttempt
  return DEFAULT_RISK_URL
}

function cloneQrPreloginCookies(base) {
  if (!base || base.kind !== 'qr' || !base.cookies) return {}
  const cookies = sanitizeCookies(base.cookies)
  delete cookies.z_c0
  return cookies
}

export function getInteractiveBrowserCapability() {
  const hasWebSocket = typeof WebSocket === 'function'
  const chromePath = findChromiumExecutable()
  const hasChromium = Boolean(chromePath && hasWebSocket)
  const hasDesktopDisplay = process.platform === 'win32' ||
    process.platform === 'darwin' ||
    Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)

  if (!hasWebSocket) {
    return { available: false, hasChromium: false, chromePath: '', reason: '当前 Node.js 环境不支持全局 WebSocket（需 Node 22+）' }
  }
  if (!chromePath) {
    return { available: false, hasChromium: false, chromePath: '', reason: '未检测到本机 Chrome / Edge / Chromium，请复制验证链接在外置浏览器打开或直接粘贴 Cookie' }
  }
  if (!hasDesktopDisplay) {
    return { available: false, hasChromium: true, chromePath, reason: '当前为无图形界面环境（如手机 proot / 无头服务器），请复制验证链接在外置浏览器打开或直接粘贴 Cookie' }
  }
  return { available: true, hasChromium: true, chromePath, reason: '' }
}

function readDevToolsActivePort(userDataDir) {
  if (!userDataDir) return ''
  try {
    const raw = readFileSync(join(userDataDir, 'DevToolsActivePort'), 'utf8')
    const lines = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    if (lines.length < 2) return ''
    const port = Number(lines[0])
    const wsPath = lines[1]
    if (!Number.isInteger(port) || port < 1 || port > 65535) return ''
    if (!wsPath.startsWith('/')) return ''
    return `ws://127.0.0.1:${port}${wsPath}`
  } catch {
    return ''
  }
}

async function waitForDevToolsWsUrl({
  userDataDir,
  getStderrUrl,
  getSpawnError,
  getExitState,
  timeoutMs = 15000,
  postExitGraceMs = 4000,
}) {
  const deadline = Date.now() + timeoutMs
  let exitWaitUntil = 0
  while (Date.now() < deadline) {
    const spawnErr = getSpawnError()
    if (spawnErr) throw new Error(`启动浏览器失败：${spawnErr.message || spawnErr}`)
    const wsUrl = getStderrUrl() || readDevToolsActivePort(userDataDir)
    if (wsUrl) return wsUrl
    const { exited, code } = getExitState()
    if (exited) {
      if (code !== null && code !== 0) {
        await sleep(100)
        const late = getStderrUrl() || readDevToolsActivePort(userDataDir)
        if (late) return late
        throw new Error(`浏览器启动后异常退出（退出码 ${code}）`)
      }
      if (!exitWaitUntil) exitWaitUntil = Math.min(deadline, Date.now() + postExitGraceMs)
      if (Date.now() >= exitWaitUntil) {
        throw new Error('浏览器启动后提前退出')
      }
    }
    await sleep(100)
  }
  const late = getStderrUrl() || readDevToolsActivePort(userDataDir)
  if (late) return late
  throw new Error(getExitState().exited ? '浏览器启动后提前退出' : '启动浏览器超时')
}

async function connectBrowserCdp(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((res, rej) => {
    const openTimer = setTimeout(() => { cleanup(); rej(new Error('连接浏览器 DevTools 超时')) }, 5000)
    const onOpen = () => { cleanup(); res() }
    const onErr = () => { cleanup(); rej(new Error('连接浏览器 DevTools 失败')) }
    const onClose = () => { cleanup(); rej(new Error('浏览器 DevTools 连接提前关闭')) }
    const cleanup = () => {
      clearTimeout(openTimer)
      ws.removeEventListener('open', onOpen)
      ws.removeEventListener('error', onErr)
      ws.removeEventListener('close', onClose)
    }
    ws.addEventListener('open', onOpen)
    ws.addEventListener('error', onErr)
    ws.addEventListener('close', onClose)
  })

  let seq = 1
  const send = (method, params = {}, cmdTimeoutMs = 8000, sessionId = '') => new Promise((res, rej) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      rej(new Error('浏览器 DevTools 连接已断开'))
      return
    }
    const id = ++seq
    let settled = false
    const cleanup = () => {
      clearTimeout(cmdTimer)
      ws.removeEventListener('message', onMsg)
      ws.removeEventListener('close', onClose)
      ws.removeEventListener('error', onErr)
    }
    const done = (err, val) => {
      if (settled) return
      settled = true
      cleanup()
      err ? rej(err) : res(val)
    }
    const cmdTimer = setTimeout(() => done(new Error(`CDP 命令超时：${method}`)), cmdTimeoutMs)
    const onMsg = (ev) => {
      let msg
      try { msg = JSON.parse(String(ev.data)) } catch { return }
      if (msg && msg.id === id) {
        if (msg.error) done(new Error(msg.error.message || `CDP error: ${method}`))
        else done(null, msg.result)
      }
    }
    const onClose = () => done(new Error(`CDP 连接已关闭：${method}`))
    const onErr = () => done(new Error(`CDP 连接异常：${method}`))
    ws.addEventListener('message', onMsg)
    ws.addEventListener('close', onClose)
    ws.addEventListener('error', onErr)
    try {
      const payload = { id, method, params }
      if (sessionId) payload.sessionId = sessionId
      ws.send(JSON.stringify(payload))
    } catch (err) {
      done(err)
    }
  })

  return { ws, send }
}

function pickBestPageTarget(targetInfos = []) {
  const pages = (Array.isArray(targetInfos) ? targetInfos : []).filter((t) => t?.type === 'page' && t.targetId)
  if (!pages.length) return null
  const isInternalUrl = (u) => /^(edge|chrome|devtools|chrome-extension|extension):/i.test(String(u || ''))
  return (
    pages.find((t) => /^about:blank(?:$|[?#])/i.test(String(t.url || ''))) ||
    pages.find((t) => /^https?:/i.test(String(t.url || ''))) ||
    pages.find((t) => !isInternalUrl(t.url)) ||
    null
  )
}

async function attachInitialPageTarget(send, { waitMs = 2000 } = {}) {
  const deadline = Date.now() + waitMs
  let target = null
  while (Date.now() < deadline) {
    const res = await send('Target.getTargets', {}, 4000).catch(() => null)
    target = pickBestPageTarget(res?.targetInfos)
    if (target) break
    await sleep(120)
  }
  let targetId = target?.targetId || ''
  if (!targetId) {
    const created = await send('Target.createTarget', { url: 'about:blank' }, 5000)
    targetId = created?.targetId || ''
  }
  if (!targetId) throw new Error('浏览器未返回可用页面目标')
  const attached = await send('Target.attachToTarget', { targetId, flatten: true }, 5000)
  const sessionId = attached?.sessionId || ''
  if (!sessionId) throw new Error('附加到浏览器标签页失败')
  return { targetId, sessionId }
}

function extractZhihuCookiesFromCdp(ckRes) {
  const out = {}
  for (const c of ckRes?.cookies || []) {
    const dom = String(c?.domain || '').toLowerCase()
    if ((dom === 'zhihu.com' || dom.endsWith('.zhihu.com')) && c?.name && c?.value) {
      out[c.name] = String(c.value)
    }
  }
  return sanitizeCookies(out)
}

async function terminateChromiumProcess(proc, exitPromise, isExited, userDataDir) {
  if (!isExited()) {
    try { proc.kill() } catch { /* ignore */ }
    await Promise.race([exitPromise, sleep(1500)])
  }
  if (!isExited()) {
    try { proc.kill('SIGKILL') } catch { /* ignore */ }
    await Promise.race([exitPromise, sleep(1000)])
  }
  if (userDataDir) {
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        rmSync(userDataDir, { recursive: true, force: true })
        break
      } catch {
        if (attempt < 5) await sleep(200)
      }
    }
  }
}

let activeBrowserSession = null

function sanitizeBrowserSession(s) {
  if (!s) return null
  return {
    id: s.id,
    mode: s.mode,
    accountId: s.accountId || '',
    accountName: s.accountName || '',
    status: s.status,
    message: s.message,
    riskUrl: s.riskUrl || '',
    currentUrl: s.currentUrl || '',
    expiresAt: s.expiresAt || 0,
    updatedAt: s.updatedAt || 0,
  }
}

export function getBrowserVerifyStatus(id = '') {
  const s = activeBrowserSession
  if (!s || (id && s.id !== id)) {
    return { status: 'none', message: '当前没有进行中的浏览器验证会话' }
  }
  return sanitizeBrowserSession(s)
}

export async function disposeBrowserVerifySession() {
  const s = activeBrowserSession
  if (!s) return
  if (typeof s.cancel === 'function') {
    await s.cancel('插件已卸载，关闭临时验证浏览器').catch(() => {})
  }
}

export async function startBrowserVerifySession({ mode = 'account', accountId = '' } = {}) {
  const cap = getInteractiveBrowserCapability()
  if (!cap.available) {
    throw new ZhihuError('NO_DESKTOP_BROWSER', cap.reason)
  }

  const normalizedMode = mode === 'login' ? 'login' : 'account'
  let targetAcc = null
  let targetUrl = `${ORIGIN}/signin`
  let seedCookies = {}

  if (normalizedMode === 'account') {
    const store = readStore()
    const targetId = String(accountId || store.activeId || '')
    targetAcc = targetId ? store.accounts[targetId] : null
    if (!targetAcc) throw new ZhihuError('NOT_FOUND', '找不到要验证的知乎账号')
    targetUrl = normalizeRiskUrl(targetAcc.blocked?.redirect)
    seedCookies = sanitizeCookies(targetAcc.cookies)
  }

  if (activeBrowserSession && ['starting', 'waiting'].includes(activeBrowserSession.status)) {
    await activeBrowserSession.cancel('已启动新的浏览器验证窗口').catch(() => {})
  }

  const id = randomUUID()
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-zhihu-verify-'))
  const args = [
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=980,760',
    'about:blank',
  ]
  if (process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0) {
    args.unshift('--no-sandbox')
  }

  const proc = spawn(cap.chromePath, args, { stdio: ['ignore', 'ignore', 'pipe'] })
  let wsUrl = ''
  let stderrBuf = ''
  let spawnError = null
  let procExited = false
  let procExitCode = null
  proc.on('error', (err) => { spawnError = err })
  const exitPromise = new Promise((resolve) => {
    proc.once('exit', (code) => { procExited = true; procExitCode = code; resolve() })
    proc.once('error', () => { procExited = true; resolve() })
  })
  proc.stderr?.on('data', (d) => {
    stderrBuf = (stderrBuf + d.toString()).slice(-8192)
    if (!wsUrl) {
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (m) wsUrl = m[1]
    }
  })

  let ws = null
  let send = null
  let currentTargetId = ''
  let currentSessionId = ''
  let browserUa = DEFAULT_UA
  const pageSend = (method, params = {}, timeoutMs = 8000) => send(method, params, timeoutMs, currentSessionId)

  try {
    wsUrl = await waitForDevToolsWsUrl({
      userDataDir,
      getStderrUrl: () => wsUrl,
      getSpawnError: () => spawnError,
      getExitState: () => ({ exited: procExited, code: procExitCode }),
      timeoutMs: 15000,
    })

    const cdp = await connectBrowserCdp(wsUrl)
    ws = cdp.ws
    send = cdp.send

    const attached = await attachInitialPageTarget(send)
    currentTargetId = attached.targetId
    currentSessionId = attached.sessionId

    await pageSend('Page.enable')
    await pageSend('Network.enable')
    await pageSend('Page.addScriptToEvaluateOnNewDocument', {
      source: 'try { if (navigator.webdriver) Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false, configurable: true }); } catch {}',
    })
    try {
      const uaRes = await pageSend('Runtime.evaluate', { expression: 'navigator.userAgent' }, 3000)
      const val = String(uaRes?.result?.value || '').trim()
      if (val && /^Mozilla\/5\.0\b/i.test(val) && !/Headless/i.test(val)) {
        browserUa = val
      }
    } catch { /* fallback to DEFAULT_UA */ }

    if (normalizedMode === 'account') {
      for (const [k, v] of Object.entries(seedCookies)) {
        const cookieParam = {
          name: k,
          value: v,
          url: `${ORIGIN}/`,
          path: '/',
          ...(k.startsWith('__Host-') ? { secure: true } : { domain: '.zhihu.com' }),
        }
        await pageSend('Network.setCookie', cookieParam).catch(() => null)
      }
    }

    await pageSend('Page.navigate', { url: targetUrl })
    await pageSend('Page.bringToFront').catch(() => {})
  } catch (err) {
    try {
      if (ws && ws.readyState === WebSocket.OPEN && send) {
        await send('Browser.close', {}, 1500).catch(() => {})
      }
    } catch { /* ignore */ }
    try { ws?.close() } catch { /* ignore */ }
    await terminateChromiumProcess(proc, exitPromise, () => procExited, userDataDir)
    throw new ZhihuError('BROWSER_LAUNCH_FAILED', err?.message || String(err))
  }

  const hasVerifyCookieChanged = (nextCookies = {}) => {
    const fresh = sanitizeCookies(nextCookies)
    for (const key of ['__zse_ck', 'z_c0']) {
      if (fresh[key] && fresh[key] !== seedCookies[key]) return true
    }
    return false
  }

  const session = {
    id,
    mode: normalizedMode,
    accountId: targetAcc?.id || '',
    accountName: targetAcc?.name || '',
    status: 'waiting',
    message: normalizedMode === 'account'
      ? `已在真浏览器打开账号「${targetAcc.name}」的知乎验证页，请在弹出窗口完成验证。`
      : '已在真浏览器打开知乎登录页，请在弹出窗口完成登录（含人机验证）。',
    riskUrl: targetUrl,
    currentUrl: targetUrl,
    browserUa,
    latestCookies: { ...seedCookies },
    leftGate: false,
    autoFinalizeFailed: false,
    startedAt: Date.now(),
    expiresAt: Date.now() + 5 * 60 * 1000,
    updatedAt: Date.now(),
    monitorTimer: null,
    finalizing: false,
    finalizePromise: null,
    cleanupDone: false,
  }

  const cleanup = async () => {
    if (session.cleanupDone) return
    session.cleanupDone = true
    if (session.monitorTimer) {
      clearInterval(session.monitorTimer)
      session.monitorTimer = null
    }
    try {
      if (ws && ws.readyState === WebSocket.OPEN) {
        await send('Browser.close', {}, 1500).catch(() => {})
      }
    } catch { /* ignore */ }
    try { ws?.close() } catch { /* ignore */ }
    await terminateChromiumProcess(proc, exitPromise, () => procExited, userDataDir)
  }

  const pullFreshCookies = async () => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return session.latestCookies
    try {
      const ckRes = await pageSend('Network.getAllCookies', {}, 4000).catch(() => send('Storage.getCookies', {}, 4000))
      const fresh = extractZhihuCookiesFromCdp(ckRes)
      if (Object.keys(fresh).length) session.latestCookies = fresh
    } catch { /* keep latestCookies */ }
    return session.latestCookies
  }

  const finalize = async (trigger = 'manual') => {
    if (session.finalizePromise) return session.finalizePromise
    if (session.status !== 'waiting') return sanitizeBrowserSession(session)

    const run = (async () => {
      if (trigger === 'expired') {
        session.status = 'expired'
        session.message = '验证超时（5 分钟），已关闭临时浏览器窗口，原账号状态未改动。'
        session.updatedAt = Date.now()
        await cleanup()
        return sanitizeBrowserSession(session)
      }

      const captured = trigger === 'closed' ? session.latestCookies : await pullFreshCookies()

      if (session.mode === 'login') {
        if (!captured.z_c0) {
          if (trigger === 'manual') {
            throw new ZhihuError('BAD_COOKIE', '浏览器里尚未检测到登录凭证 z_c0，请先在弹窗完成登录再点击同步。')
          }
          session.status = 'cancelled'
          session.message = '浏览器窗口已关闭，未检测到知乎登录凭证 z_c0。'
          session.updatedAt = Date.now()
          await cleanup()
          return sanitizeBrowserSession(session)
        }
        const tempAcc = { id: 'tmp', name: 'tmp', userAgent: session.browserUa || DEFAULT_UA, cookies: { ...captured } }
        const me = await zhihuFetchJson(`${ORIGIN}/api/v4/me`, { account: tempAcc })
        const uid = String(me.uid || me.id || me.url_token || randomUUID())
        const saved = upsertAccount({
          id: uid,
          name: me.name || me.url_token || `知乎用户_${uid.slice(-4)}`,
          urlToken: me.url_token || '',
          isVip: Boolean(me.vip_info?.is_vip),
          cookies: captured,
          userAgent: session.browserUa || DEFAULT_UA,
          replaceCookies: true,
        })
        session.accountId = saved.id
        session.accountName = saved.name
        session.status = 'succeeded'
        session.message = `已通过真实浏览器登录并保存账号「${saved.name}」。`
        session.updatedAt = Date.now()
        await cleanup()
        return sanitizeBrowserSession(session)
      }

      // mode === 'account'
      if (!Object.keys(captured).length) {
        if (trigger === 'manual') {
          throw new ZhihuError('BAD_COOKIE', '暂未读取到有效的知乎 Cookie，请确认页面已加载完成。')
        }
        session.status = 'cancelled'
        session.message = '浏览器窗口已关闭，未检测到可用 Cookie，保留原账号状态。'
        session.updatedAt = Date.now()
        await cleanup()
        return sanitizeBrowserSession(session)
      }

      if (trigger === 'closed' && !(captured.z_c0 && (session.leftGate || hasVerifyCookieChanged(captured)))) {
        session.status = 'cancelled'
        session.message = '浏览器窗口已关闭，未检测到验证完成或凭证更新，已保留原账号与风控标记。'
        session.updatedAt = Date.now()
        await cleanup()
        return sanitizeBrowserSession(session)
      }

      updateAccountCookies(session.accountId, captured, {
        replace: Boolean(captured.z_c0),
        userAgent: session.browserUa || DEFAULT_UA,
      })
      setAccountBlocked(session.accountId, null)
      session.status = 'succeeded'
      session.message = trigger === 'closed'
        ? `浏览器窗口已关闭，已同步账号「${session.accountName}」最新 Cookie 并清除风控标记，请点「检测连通性」确认。`
        : `已通过真实浏览器同步账号「${session.accountName}」最新 Cookie 并清除风控标记。`
      session.updatedAt = Date.now()
      await cleanup()
      return sanitizeBrowserSession(session)
    })()

    session.finalizePromise = run
    try {
      return await run
    } catch (err) {
      if (trigger === 'manual') {
        // 手动同步若只是还没登录完，允许用户继续在窗口操作，不销毁会话
        session.finalizePromise = null
        throw err
      }
      if (trigger === 'auto') {
        // 自动跳转后的 /api/v4/me 偶发抖动不杀窗口：保留浏览器并提示用户手动点同步
        session.finalizePromise = null
        session.autoFinalizeFailed = true
        session.message = `检测到页面已跳转，但自动校验账号暂时失败（${err?.message || err}）。窗口已保留，请点击「我已完成，同步 Cookie」重试。`
        session.updatedAt = Date.now()
        return sanitizeBrowserSession(session)
      }
      session.status = 'failed'
      session.message = err?.message || String(err)
      session.updatedAt = Date.now()
      await cleanup()
      return sanitizeBrowserSession(session)
    }
  }

  session.complete = () => finalize('manual')
  session.cancel = async (reason = '已取消并关闭验证浏览器窗口') => {
    if (session.status === 'waiting') {
      session.status = 'cancelled'
      session.message = reason
      session.updatedAt = Date.now()
    }
    await cleanup()
    return sanitizeBrowserSession(session)
  }

  let tickInFlight = false
  session.monitorTimer = setInterval(async () => {
    if (tickInFlight || session.status !== 'waiting' || session.finalizePromise) return
    tickInFlight = true
    try {
      if (Date.now() > session.expiresAt) {
        await finalize('expired')
        return
      }
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        await finalize('closed')
        return
      }
      await pullFreshCookies()
      let href = ''
      try {
        const evalRes = await pageSend('Runtime.evaluate', { expression: 'location.href' }, 3000)
        href = String(evalRes?.result?.value || '')
      } catch {
        const tRes = await send('Target.getTargets', {}, 3000).catch(() => null)
        if (!tRes) {
          await finalize('closed')
          return
        }
        const stillHere = (tRes.targetInfos || []).find((t) => t.targetId === currentTargetId)
        if (!stillHere) {
          const nextPage = pickBestPageTarget(tRes.targetInfos)
          if (!nextPage) {
            await finalize('closed')
            return
          }
          const reattached = await send('Target.attachToTarget', { targetId: nextPage.targetId, flatten: true }, 4000).catch(() => null)
          if (!reattached?.sessionId) {
            await finalize('closed')
            return
          }
          currentTargetId = nextPage.targetId
          currentSessionId = reattached.sessionId
          await pageSend('Page.enable').catch(() => {})
          await pageSend('Network.enable').catch(() => {})
          href = String(nextPage.url || '')
        }
      }
      if (href) {
        session.currentUrl = href
        session.updatedAt = Date.now()
      }
      if (Date.now() - session.startedAt < 2000) return
      try {
        const curU = new URL(href)
        const host = curU.hostname.toLowerCase()
        const isZh = host === 'zhihu.com' || host.endsWith('.zhihu.com')
        const onGate = curU.pathname.startsWith('/account/unhuman') || curU.pathname.startsWith('/signin')
        if (isZh && !onGate) {
          session.leftGate = true
          if (!session.autoFinalizeFailed && session.latestCookies.z_c0) {
            await finalize('auto')
          }
        }
      } catch { /* non-http url like about:blank */ }
    } finally {
      tickInFlight = false
    }
  }, 1500)

  ws.addEventListener('close', () => {
    if (session.status === 'waiting' && !session.finalizePromise) {
      finalize('closed').catch(() => {})
    }
  })

  activeBrowserSession = session
  return sanitizeBrowserSession(session)
}

export async function completeBrowserVerifySession(id = '') {
  const s = activeBrowserSession
  if (!s || (id && s.id !== id)) {
    throw new ZhihuError('NOT_FOUND', '验证浏览器会话不存在或已结束')
  }
  return await s.complete()
}

export async function cancelBrowserVerifySession(id = '') {
  const s = activeBrowserSession
  if (!s || (id && s.id !== id)) {
    return { status: 'none', message: '验证会话已结束' }
  }
  return await s.cancel()
}

async function simpleRequest(url, { method = 'GET', headers = {}, body, cookies = {}, timeoutMs = 15000 } = {}) {
  const cookieStr = cookieHeader(cookies)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  let res
  let text
  try {
    res = await fetch(url, {
      method,
      headers: {
        'User-Agent': DEFAULT_UA,
        'Accept': 'application/json, text/html, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        ...(cookieStr ? { Cookie: cookieStr } : {}),
        ...headers,
      },
      body,
      redirect: 'manual',
      signal: ctrl.signal,
    })
    text = await res.text()
  } catch (err) {
    const msg = err?.name === 'AbortError' ? `请求超时（${Math.round(timeoutMs / 1000)}s）` : (err?.message || '网络请求失败')
    throw new Error(msg)
  } finally {
    clearTimeout(timer)
  }
  const sc = parseSetCookies(res)
  applyCookiePatch(cookies, sc)
  let json = null
  try { json = parseZhihuJson(text) } catch { /* ignore */ }
  return { status: res.status, headers: res.headers, text, json }
}

export async function prewarmCookiesWithChromium() {
  if (typeof WebSocket !== 'function') {
    return { ok: false, error: '当前 Node.js 环境不支持全局 WebSocket（需 Node 22+），无法执行浏览器预热' }
  }
  const chromePath = findChromiumExecutable()
  if (!chromePath) return { ok: false, error: '未找到本机 Chrome / Edge / Chromium 可执行文件' }
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-zhihu-chrome-'))
  const args = [
    '--headless=new', '--disable-gpu', '--disable-dev-shm-usage',
    '--disable-blink-features=AutomationControlled', '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`, '--no-first-run', '--no-default-browser-check',
    '--window-size=430,820', 'about:blank',
  ]
  if (process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0) {
    args.unshift('--no-sandbox')
  }
  const proc = spawn(chromePath, args, { stdio: ['ignore', 'ignore', 'pipe'] })

  let wsUrl = ''
  let stderrBuf = ''
  let spawnError = null
  let procExited = false
  let procExitCode = null
  proc.on('error', (err) => { spawnError = err })
  const exitPromise = new Promise((resolve) => {
    proc.once('exit', (code) => { procExited = true; procExitCode = code; resolve() })
    proc.once('error', () => { procExited = true; resolve() })
  })
  proc.stderr?.on('data', (d) => {
    stderrBuf = (stderrBuf + d.toString()).slice(-8192)
    if (!wsUrl) {
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (m) wsUrl = m[1]
    }
  })

  let ws = null
  let send = null
  try {
    wsUrl = await waitForDevToolsWsUrl({
      userDataDir,
      getStderrUrl: () => wsUrl,
      getSpawnError: () => spawnError,
      getExitState: () => ({ exited: procExited, code: procExitCode }),
      timeoutMs: 15000,
    })

    const cdp = await connectBrowserCdp(wsUrl)
    ws = cdp.ws
    send = cdp.send
    const { sessionId } = await attachInitialPageTarget(send)
    const pageSend = (method, params = {}, timeoutMs = 8000) => send(method, params, timeoutMs, sessionId)

    await pageSend('Page.enable')
    await pageSend('Network.enable')
    await pageSend('Page.addScriptToEvaluateOnNewDocument', {
      source: 'try { if (navigator.webdriver) Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false, configurable: true }); } catch {}',
    })
    await pageSend('Emulation.setUserAgentOverride', { userAgent: DEFAULT_UA })
    await pageSend('Page.navigate', { url: `${ORIGIN}/signin` })
    await sleep(3500)
    const ckRes = await pageSend('Network.getAllCookies').catch(() => send('Storage.getCookies'))
    const titleRes = await pageSend('Runtime.evaluate', { expression: 'document.title' })
    const cookies = {}
    for (const c of ckRes?.cookies || []) {
      if (c.domain?.includes('zhihu.com') && c.name !== 'z_c0') cookies[c.name] = c.value
    }
    return { ok: true, cookies, title: titleRes?.result?.value || '' }
  } catch (err) {
    return { ok: false, error: err?.message || String(err) }
  } finally {
    try {
      if (ws && ws.readyState === WebSocket.OPEN && send) {
        await send('Browser.close', {}, 1500).catch(() => {})
      }
    } catch { /* ignore */ }
    try { ws?.close() } catch { /* ignore */ }
    await terminateChromiumProcess(proc, exitPromise, () => procExited, userDataDir)
  }
}

export async function startQrLogin({ inheritAttemptId = '', useChromiumPrewarm = false } = {}) {
  pruneExpiredAttempts()
  const id = randomUUID()
  const rawBase = inheritAttemptId ? qrAttempts.get(inheritAttemptId) : getLatestQrAttempt()
  const base = rawBase && rawBase.kind === 'qr' ? rawBase : null
  const cookies = cloneQrPreloginCookies(base)
  const attempt = {
    id,
    kind: 'qr',
    accountId: '',
    cookies,
    status: 'starting',
    message: '正在初始化知乎扫码登录…',
    token: '',
    link: '',
    qrDataUrl: '',
    riskUrl: '',
    expiresAt: Date.now() + 180000,
    accountName: '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
  qrAttempts.set(id, attempt)
  latestQrAttemptId = id

  try {
    if (useChromiumPrewarm) {
      const pre = await prewarmCookiesWithChromium()
      if (pre.ok && pre.cookies) {
        applyCookiePatch(cookies, pre.cookies)
        delete cookies.z_c0
      }
    }
    await simpleRequest(`${ORIGIN}/signin`, { cookies }).catch(() => null)
    await simpleRequest(`${ORIGIN}/udid`, {
      method: 'POST',
      cookies,
      headers: { Referer: `${ORIGIN}/signin`, Origin: ORIGIN },
      body: '',
    }).catch(() => null)
    delete cookies.z_c0

    const qrRes = await simpleRequest(`${ORIGIN}/api/v3/account/api/login/qrcode`, {
      method: 'POST',
      cookies,
      headers: {
        Referer: `${ORIGIN}/signin`,
        Origin: ORIGIN,
        ...(cookies._xsrf ? { 'x-xsrftoken': cookies._xsrf } : {}),
      },
      body: '{}',
    })
    const data = qrRes.json?.data || qrRes.json || {}
    const errCode = Number(data?.error?.code)
    if (
      qrRes.status === 403 ||
      [40352, 40362, 62, 10001, 10002].includes(errCode) ||
      data?.error?.need_login ||
      /unhuman|zh-zse-ck|安全验证/.test(String(qrRes.text || '').slice(0, 800))
    ) {
      attempt.status = 'risk_control'
      attempt.riskUrl = normalizeRiskUrl(data?.error?.redirect, qrRes.text)
      attempt.message = data?.error?.message || '生成二维码前触发知乎安全验证：请复制验证链接在外置浏览器打开，或在桌面端使用「浏览器弹窗登录」、直接粘贴 Cookie 导入。'
      attempt.updatedAt = Date.now()
      return sanitizeAttempt(attempt)
    }
    const token = data.token || data.qrcode_token
    const link = data.link
    if (qrRes.status >= 400 || !token || !link) {
      attempt.status = 'failed'
      attempt.message = data?.error?.message || `获取知乎二维码失败（HTTP ${qrRes.status}）`
      attempt.updatedAt = Date.now()
      return sanitizeAttempt(attempt)
    }
    attempt.token = token
    attempt.link = link
    attempt.expiresAt = data.expires_at ? (Number(data.expires_at) < 1e10 ? Number(data.expires_at) * 1000 : Number(data.expires_at)) : (Date.now() + 180000)
    attempt.qrDataUrl = await QRCode.toDataURL(link, { width: 220, margin: 1 })
    attempt.status = 'waiting'
    attempt.message = '请用手机知乎 App 扫一扫二维码登录'
    attempt.updatedAt = Date.now()
    return sanitizeAttempt(attempt)
  } catch (err) {
    attempt.status = 'failed'
    attempt.message = err?.message || String(err)
    attempt.updatedAt = Date.now()
    return sanitizeAttempt(attempt)
  }
}

export async function pollQrLogin(id = '') {
  const attempt = id ? qrAttempts.get(id) : getLatestQrAttempt()
  if (!attempt || attempt.kind !== 'qr') {
    return { ok: false, status: 'none', message: '还没有生成二维码，请先点击生成。' }
  }
  if (attempt.status === 'succeeded') return { ok: true, ...sanitizeAttempt(attempt) }
  if (attempt.status === 'risk_control') return { ok: true, ...sanitizeAttempt(attempt) }
  if (!attempt.token) {
    return { ...sanitizeAttempt(attempt), ok: false, status: attempt.status || 'none', message: attempt.message || '二维码尚未就绪，请重新生成。' }
  }
  if (Date.now() > attempt.expiresAt) {
    attempt.status = 'expired'
    attempt.message = '二维码已过期，请重新生成。'
    attempt.updatedAt = Date.now()
    return { ok: true, ...sanitizeAttempt(attempt) }
  }

  const scanUrl = `${ORIGIN}/api/v3/account/api/login/qrcode/${encodeURIComponent(attempt.token)}/scan_info`
  const signed = signHeaders(scanUrl, attempt.cookies.d_c0 || '')
  let res
  try {
    res = await simpleRequest(scanUrl, {
      cookies: attempt.cookies,
      headers: {
        Referer: `${ORIGIN}/signin`,
        Origin: ORIGIN,
        ...(attempt.cookies._xsrf ? { 'x-xsrftoken': attempt.cookies._xsrf } : {}),
        ...signed,
      },
    })
  } catch (err) {
    return { ...sanitizeAttempt(attempt), ok: false, status: attempt.status || 'waiting', message: `查询扫码状态失败：${err?.message || err}` }
  }
  const info = res.json?.data || res.json || {}
  if (info.z_c0) attempt.cookies.z_c0 = info.z_c0

  if (res.status === 403 || info?.error?.code === 40352 || info?.error?.need_login) {
    attempt.status = 'risk_control'
    attempt.riskUrl = normalizeRiskUrl(info?.error?.redirect, res.text)
    attempt.message = info?.error?.message || '扫码触发知乎安全验证：请复制验证链接在外置浏览器打开，或在桌面端改用「浏览器弹窗登录」/ 粘贴 Cookie 导入。'
    attempt.updatedAt = Date.now()
    return { ok: true, ...sanitizeAttempt(attempt) }
  }
  if (info.status === 2) {
    attempt.status = 'expired'
    attempt.message = '二维码已过期，请重新生成。'
    attempt.updatedAt = Date.now()
    return { ok: true, ...sanitizeAttempt(attempt) }
  }
  if (info.user_id || info.access_token || attempt.cookies.z_c0) {
    await simpleRequest(`${ORIGIN}/`, { cookies: attempt.cookies }).catch(() => null)
    const meRes = await simpleRequest(`${ORIGIN}/api/v4/me`, {
      cookies: attempt.cookies,
      headers: {
        Referer: `${ORIGIN}/`,
        ...signHeaders(`${ORIGIN}/api/v4/me`, attempt.cookies.d_c0 || ''),
      },
    }).catch(() => null)
    if (attempt.cookies.z_c0) {
      const me = meRes?.json || {}
      const uid = String(me.uid || me.id || info.user_id || randomUUID())
      const saved = upsertAccount({
        id: uid,
        name: me.name || `知乎用户_${uid.slice(-4)}`,
        urlToken: me.url_token || '',
        isVip: Boolean(me.vip_info?.is_vip),
        cookies: { ...attempt.cookies },
        userAgent: DEFAULT_UA,
      })
      attempt.status = 'succeeded'
      attempt.accountName = saved.name
      attempt.message = `扫码登录成功！已保存账号「${saved.name}」。`
      attempt.updatedAt = Date.now()
      return { ok: true, ...sanitizeAttempt(attempt) }
    }
  }
  if (info.status === 1) {
    attempt.status = 'scanned'
    attempt.message = '已扫码，请在知乎 App 上点击确认登录。'
  } else {
    attempt.status = 'waiting'
    attempt.message = '等待扫码确认中…'
  }
  attempt.updatedAt = Date.now()
  return { ok: true, ...sanitizeAttempt(attempt) }
}
