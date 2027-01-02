import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { DEFAULT_UA, IMAGE_READ_MODES, imageCacheDir, readSettings } from './store.js'

const ORIGIN = 'https://www.zhihu.com'

function safeFromCodePoint(code, rawMatch) {
  if (!Number.isInteger(code) || code <= 0 || code > 0x10FFFF) return code === 0 ? '' : rawMatch
  if (code >= 0xD800 && code <= 0xDFFF) return rawMatch
  try {
    return String.fromCodePoint(code)
  } catch {
    return rawMatch
  }
}

export function decodeHtmlEntities(str) {
  if (!str) return ''
  return String(str)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (m, n) => safeFromCodePoint(Number(n), m))
    .replace(/&#x([0-9a-fA-F]+);/g, (m, hex) => safeFromCodePoint(parseInt(hex, 16), m))
}

export function normalizeZhihuImgUrl(rawUrl) {
  let u = decodeHtmlEntities(String(rawUrl || '').trim())
  if (!u || /^data:/i.test(u)) return ''
  if (u.startsWith('//')) u = 'https:' + u
  if (!/^https?:\/\//i.test(u)) return ''
  return u
}

export function isAllowedZhimgUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim())
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
    const host = u.hostname.toLowerCase()
    return host === 'zhimg.com' || host.endsWith('.zhimg.com')
  } catch {
    return false
  }
}

function zhimgCacheKey(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim())
    if (u.hostname.toLowerCase().endsWith('.zhimg.com')) return u.pathname
    return `${u.hostname}${u.pathname}`
  } catch {
    return String(rawUrl || '').split('?')[0]
  }
}

function getHtmlAttr(tag, name) {
  const re = new RegExp(`(?:^|[\\s"'/>])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')
  const m = String(tag || '').match(re)
  return m ? decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? '').trim() : ''
}

function replaceMathImgs(html) {
  return String(html || '').replace(/<img\b[^>]*>/gi, (tag) => {
    const formula = getHtmlAttr(tag, 'data-formula')
    if (formula) return `$${formula}$`
    const src = getHtmlAttr(tag, 'src')
    const eqMatch = src.match(/zhihu\.com\/equation\?tex=([^&]+)/i)
    if (eqMatch) {
      try {
        return `$${decodeURIComponent(eqMatch[1].replace(/\+/g, ' '))}$`
      } catch {
        return `$${eqMatch[1]}$`
      }
    }
    return tag
  })
}

export function unwrapZhihuRedirectUrl(rawUrl) {
  const u = normalizeZhihuImgUrl(rawUrl)
  if (!u) return ''
  try {
    const parsed = new URL(u)
    if (/^link\.zhihu\.com$/i.test(parsed.hostname)) {
      const target = parsed.searchParams.get('target')
      if (target) {
        const decoded = normalizeZhihuImgUrl(target)
        if (decoded) return decoded
      }
    }
  } catch { /* ignore */ }
  return u
}

export function resolveImageMode(override, cfg = readSettings()) {
  if (override === true) return 'auto'
  if (override === false) return 'off'
  const s = String(override ?? '').trim().toLowerCase()
  if (IMAGE_READ_MODES.includes(s)) return s
  return IMAGE_READ_MODES.includes(cfg?.imageReadMode) ? cfg.imageReadMode : 'index'
}

export function extractHtmlWithImages(html, { maxLen = 2500, includeImages = true, maxImages = 30, preserveLinks = true } = {}) {
  if (!html) return { text: '', images: [] }
  const images = []
  const seenKeys = new Map()
  const references = new Map()

  const parsePositiveInt = (val) => {
    const n = Math.trunc(Number(val))
    return Number.isInteger(n) && n > 0 && n <= 20000 ? n : 0
  }

  const registerImage = (preferredUrl, originalUrl, caption, width = 0, height = 0) => {
    const url = normalizeZhihuImgUrl(preferredUrl) || normalizeZhihuImgUrl(originalUrl)
    if (!url) return null
    const orig = normalizeZhihuImgUrl(originalUrl) || url
    const dedupeKey = zhimgCacheKey(url)
    const cleanCaption = String(caption || '').replace(/\s+/g, ' ').trim().slice(0, 120)
    const w = parsePositiveInt(width)
    const h = parsePositiveInt(height)
    if (seenKeys.has(dedupeKey)) {
      const existing = seenKeys.get(dedupeKey)
      if (!existing.caption && cleanCaption) existing.caption = cleanCaption
      if (!existing.width && w) existing.width = w
      if (!existing.height && h) existing.height = h
      return existing
    }
    const item = {
      index: images.length + 1,
      url,
      ...(orig !== url ? { originalUrl: orig } : {}),
      ...(cleanCaption ? { caption: cleanCaption } : {}),
      ...(w && h ? { width: w, height: h } : {}),
    }
    images.push(item)
    seenKeys.set(dedupeKey, item)
    return item
  }

  let text = replaceMathImgs(String(html))
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')

  const handleFigure = (_full, inner) => {
    const capMatch = inner.match(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i)
    const rawCaption = capMatch
      ? decodeHtmlEntities(capMatch[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
      : ''
    const imgTags = inner.match(/<img\b[^>]*>/gi) || []
    let preferred = ''
    let original = ''
    let alt = ''
    let width = 0
    let height = 0
    for (const tag of imgTags) {
      const actual = normalizeZhihuImgUrl(getHtmlAttr(tag, 'data-actualsrc'))
      const orig = normalizeZhihuImgUrl(getHtmlAttr(tag, 'data-original'))
      const src = normalizeZhihuImgUrl(getHtmlAttr(tag, 'src'))
      if (!alt) alt = getHtmlAttr(tag, 'alt')
      if (!original && orig) original = orig
      if (!preferred && actual) preferred = actual
      if (!preferred && src) preferred = src
      if (!width) width = parsePositiveInt(getHtmlAttr(tag, 'data-rawwidth')) || parsePositiveInt(getHtmlAttr(tag, 'width'))
      if (!height) height = parsePositiveInt(getHtmlAttr(tag, 'data-rawheight')) || parsePositiveInt(getHtmlAttr(tag, 'height'))
    }
    const caption = rawCaption || alt
    const item = registerImage(preferred, original, caption, width, height)
    if (!item || !includeImages) return rawCaption ? `\n${rawCaption}\n` : ''
    return `\n[图${item.index}${item.caption ? `: ${item.caption}` : ''}]\n`
  }

  const handleImg = (tag) => {
    const actual = normalizeZhihuImgUrl(getHtmlAttr(tag, 'data-actualsrc'))
    const orig = normalizeZhihuImgUrl(getHtmlAttr(tag, 'data-original'))
    const src = normalizeZhihuImgUrl(getHtmlAttr(tag, 'src'))
    const alt = getHtmlAttr(tag, 'alt')
    const width = parsePositiveInt(getHtmlAttr(tag, 'data-rawwidth')) || parsePositiveInt(getHtmlAttr(tag, 'width'))
    const height = parsePositiveInt(getHtmlAttr(tag, 'data-rawheight')) || parsePositiveInt(getHtmlAttr(tag, 'height'))
    const item = registerImage(actual || src, orig, alt, width, height)
    if (!item || !includeImages) return alt ? `[图片:${alt}]` : ''
    return `\n[图${item.index}${item.caption ? `: ${item.caption}` : ''}]\n`
  }

  const handleNestedMedia = (fragment) =>
    String(fragment || '').replace(
      /<figure\b[^>]*>([\s\S]*?)<\/figure>|<noscript\b[^>]*>[\s\S]*?<\/noscript>|<img\b[^>]*>/gi,
      (m, fInner) => {
        if (fInner !== undefined) return handleFigure(m, fInner)
        if (/^<noscript\b/i.test(m)) return ''
        return handleImg(m)
      }
    )

  const handleAnchor = (attrs, inner) => {
    const cls = getHtmlAttr(attrs, 'class')
    const rawHref = getHtmlAttr(attrs, 'href')
    const href = normalizeZhihuImgUrl(rawHref)
    const isCommentImg = /\b(comment_img|comment_sticker|comment_gif)\b/i.test(cls)
    const isZhimgLink = href && isAllowedZhimgUrl(href) && /\.(jpe?g|png|webp|gif)(\?|$)/i.test(href)
    if (isCommentImg || isZhimgLink) {
      const innerText = decodeHtmlEntities(String(inner || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
      const isGenericLabel = !innerText || /^(查看图片|查看表情|查看动图|图片)$/i.test(innerText)
      const caption = isGenericLabel ? (/\bcomment_sticker\b/i.test(cls) ? '评论表情' : '') : innerText
      const item = registerImage(href, href, caption)
      if (!item || !includeImages) return isGenericLabel ? '[图片]' : `[图片:${innerText}]`
      return ` [图${item.index}${item.caption ? `: ${item.caption}` : ''}] `
    }

    const processedInner = handleNestedMedia(inner)
    const draftType = getHtmlAttr(attrs, 'data-draft-type').toLowerCase()
    const draftNode = getHtmlAttr(attrs, 'data-draft-node').toLowerCase()
    const isLinkCard = draftType === 'link-card' || draftNode === 'block'
    if (!preserveLinks) {
      return isLinkCard ? `\n${processedInner}\n` : processedInner
    }
    if (/\bmember_mention\b/i.test(cls) || /\[图\d+/.test(processedInner)) {
      return processedInner
    }
    const realUrl = unwrapZhihuRedirectUrl(rawHref)
    if (!realUrl) {
      return isLinkCard ? `\n${processedInner}\n` : processedInner
    }
    const label = decodeHtmlEntities(processedInner.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
    const hasEllipsis = /class\s*=\s*["'][^"']*\bellipsis\b/i.test(String(inner || ''))
    const draftTitle = getHtmlAttr(attrs, 'data-draft-title').replace(/\s+/g, ' ').trim()
    if (isLinkCard) {
      const cardLabel = (label && !/^https?:\/\//i.test(label) && !hasEllipsis) ? label : draftTitle
      return cardLabel && cardLabel !== realUrl ? `\n[${cardLabel}](${realUrl})\n` : `\n${realUrl}\n`
    }
    if (!label || hasEllipsis || label === realUrl || /^https?:\/\//i.test(label)) {
      return realUrl
    }
    return `[${label}](${realUrl})`
  }

  const handleSup = (attrs, inner) => {
    if (!preserveLinks) return inner
    const draftType = getHtmlAttr(attrs, 'data-draft-type').toLowerCase()
    const rawNum = getHtmlAttr(attrs, 'data-numero')
    const refText = getHtmlAttr(attrs, 'data-text').replace(/\s+/g, ' ').trim()
    const refUrl = unwrapZhihuRedirectUrl(getHtmlAttr(attrs, 'data-url'))
    if (draftType === 'reference' || (rawNum && (refText || refUrl))) {
      const plain = decodeHtmlEntities(String(inner || '').replace(/<[^>]+>/g, '')).replace(/[\[\]\s]/g, '')
      const num = rawNum || plain
      if (num && (refText || refUrl) && !references.has(num)) {
        references.set(num, { num, text: refText, url: refUrl })
      }
    }
    return inner
  }

  text = text.replace(
    /<figure\b[^>]*>([\s\S]*?)<\/figure>|<noscript\b[^>]*>[\s\S]*?<\/noscript>|<a\b([^>]*)>([\s\S]*?)<\/a>|<sup\b([^>]*)>([\s\S]*?)<\/sup>|<img\b[^>]*>/gi,
    (full, figInner, aAttrs, aInner, supAttrs, supInner) => {
      if (figInner !== undefined) return handleFigure(full, figInner)
      if (/^<noscript\b/i.test(full)) return ''
      if (aAttrs !== undefined) return handleAnchor(aAttrs, aInner)
      if (supAttrs !== undefined) return handleSup(supAttrs, supInner)
      return handleImg(full)
    }
  )

  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|blockquote|h[1-6]|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<blockquote[^>]*>/gi, '> ')
    .replace(/<[^>]+>/g, '')

  text = decodeHtmlEntities(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n[ ]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  if (preserveLinks && references.size > 0) {
    const sortedRefs = Array.from(references.values()).sort((a, b) => {
      const na = Number(a.num)
      const nb = Number(b.num)
      if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb
      return String(a.num).localeCompare(String(b.num))
    })
    const refLines = sortedRefs.map((r) => {
      const body = [r.text, r.url].filter(Boolean).join(' ')
      return `[${r.num}] ${body}`.trim()
    })
    text = `${text}\n\n参考文献:\n${refLines.join('\n')}`.trim()
  }

  if (maxLen > 0 && text.length > maxLen) {
    text = text.slice(0, maxLen) + '…(已截断)'
  }
  return {
    text,
    images: includeImages ? images.slice(0, Math.max(0, maxImages)) : [],
    totalImages: includeImages ? images.length : 0,
  }
}

export function cleanHtml(html, maxLen = 2500, { preserveLinks = false } = {}) {
  return extractHtmlWithImages(html, { maxLen, includeImages: false, preserveLinks }).text
}

function extFromContentType(contentType, url = '') {
  const ct = String(contentType || '').toLowerCase()
  if (ct.includes('png')) return '.png'
  if (ct.includes('webp')) return '.webp'
  if (ct.includes('gif')) return '.gif'
  if (ct.includes('jpeg') || ct.includes('jpg')) return '.jpg'
  const m = String(url).split('?')[0].match(/\.(jpe?g|png|webp|gif)$/i)
  return m ? ('.' + m[1].toLowerCase().replace('jpeg', 'jpg')) : '.jpg'
}

export function cleanupImageCache({ maxAgeMs = 24 * 3600 * 1000, maxFiles = 80 } = {}) {
  const dir = imageCacheDir()
  if (!existsSync(dir)) return { removed: 0 }
  const now = Date.now()
  let entries = []
  try {
    entries = readdirSync(dir)
      .map((name) => {
        const full = join(dir, name)
        try {
          const st = statSync(full)
          if (!st.isFile()) return null
          return { full, mtimeMs: st.mtimeMs }
        } catch {
          return null
        }
      })
      .filter(Boolean)
  } catch {
    return { removed: 0 }
  }

  let removed = 0
  const kept = []
  for (const e of entries) {
    if (now - e.mtimeMs > maxAgeMs) {
      try { rmSync(e.full, { force: true }); removed++ } catch { /* ignore */ }
    } else {
      kept.push(e)
    }
  }
  if (kept.length > maxFiles) {
    kept.sort((a, b) => a.mtimeMs - b.mtimeMs)
    const excess = kept.length - maxFiles
    for (let i = 0; i < excess; i++) {
      try { rmSync(kept[i].full, { force: true }); removed++ } catch { /* ignore */ }
    }
  }
  return { removed }
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function downloadZhihuImages(inputUrls, { maxCount } = {}) {
  const cfg = readSettings()
  const limit = Math.max(1, Math.min(15, Math.trunc(Number(maxCount) || cfg.maxImagesPerItem || 4)))
  const rawList = Array.isArray(inputUrls)
    ? inputUrls
    : String(inputUrls || '').split(/[\n,]+/).map((s) => s.trim()).filter(Boolean)

  const targets = []
  const seen = new Set()
  for (const entry of rawList) {
    const rawUrl = typeof entry === 'string' ? entry : (entry?.url || entry?.originalUrl || '')
    const url = normalizeZhihuImgUrl(rawUrl)
    if (!url) continue
    const key = zhimgCacheKey(url)
    if (seen.has(key)) continue
    seen.add(key)
    targets.push({
      url,
      caption: typeof entry === 'object' && entry?.caption ? String(entry.caption) : '',
      index: typeof entry === 'object' && Number.isFinite(Number(entry?.index)) ? Number(entry.index) : targets.length + 1,
    })
    if (targets.length >= limit) break
  }

  if (targets.length === 0) {
    throw new Error('请提供至少一个有效的知乎图片链接（*.zhimg.com）')
  }

  const dir = imageCacheDir()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  cleanupImageCache()

  const items = []
  const MAX_BYTES = 10 * 1024 * 1024
  const exts = ['.jpg', '.png', '.webp', '.gif']

  for (let i = 0; i < targets.length; i++) {
    const t = targets[i]
    if (!isAllowedZhimgUrl(t.url)) {
      items.push({ index: t.index, url: t.url, ok: false, error: '仅允许下载知乎图床（*.zhimg.com）图片' })
      continue
    }

    const hash = createHash('sha1').update(zhimgCacheKey(t.url)).digest('hex').slice(0, 16)
    let cachedPath = ''
    for (const ext of exts) {
      const candidate = join(dir, `zhimg-${hash}${ext}`)
      try {
        if (existsSync(candidate) && statSync(candidate).size > 0) {
          cachedPath = candidate
          break
        }
      } catch { /* ignore */ }
    }
    if (cachedPath) {
      const st = statSync(cachedPath)
      items.push({
        index: t.index,
        url: t.url,
        ...(t.caption ? { caption: t.caption } : {}),
        ok: true,
        cached: true,
        localPath: cachedPath,
        bytes: st.size,
      })
      continue
    }

    if (i > 0) await sleepMs(120 + Math.floor(Math.random() * 140))
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 15000)
    try {
      let currentUrl = t.url
      let res = null
      let redirectErr = ''
      for (let hop = 0; hop < 6; hop++) {
        if (!isAllowedZhimgUrl(currentUrl)) {
          redirectErr = '图片重定向目标超出知乎图床（*.zhimg.com）范围'
          break
        }
        res = await fetch(currentUrl, {
          method: 'GET',
          headers: {
            'User-Agent': DEFAULT_UA,
            'Referer': `${ORIGIN}/`,
            'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          },
          redirect: 'manual',
          signal: ctrl.signal,
        })
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get('location')
          await res.body?.cancel().catch(() => {})
          if (!loc) {
            redirectErr = `重定向缺少 Location（HTTP ${res.status}）`
            break
          }
          try {
            currentUrl = new URL(loc, currentUrl).href
          } catch {
            redirectErr = '图片重定向地址无效'
            break
          }
          if (hop === 5) redirectErr = '图片重定向次数过多'
          continue
        }
        break
      }
      if (redirectErr) {
        items.push({ index: t.index, url: t.url, ok: false, error: redirectErr })
        continue
      }
      if (!res || !res.ok) {
        await res?.body?.cancel().catch(() => {})
        items.push({ index: t.index, url: t.url, ok: false, error: `HTTP ${res?.status || 'ERR'}` })
        continue
      }
      if (!isAllowedZhimgUrl(res.url || currentUrl)) {
        await res.body?.cancel().catch(() => {})
        items.push({ index: t.index, url: t.url, ok: false, error: '图片最终地址不在知乎图床（*.zhimg.com）范围内' })
        continue
      }
      const contentType = String(res.headers.get('content-type') || '').toLowerCase()
      if (contentType && (!contentType.startsWith('image/') || contentType.includes('svg'))) {
        await res.body?.cancel().catch(() => {})
        items.push({ index: t.index, url: t.url, ok: false, error: `非位图图片响应：${contentType}` })
        continue
      }
      const declaredLen = Number(res.headers.get('content-length'))
      if (Number.isFinite(declaredLen) && declaredLen > MAX_BYTES) {
        await res.body?.cancel().catch(() => {})
        items.push({ index: t.index, url: t.url, ok: false, error: `图片超过 10MB 限制（${declaredLen} 字节）` })
        continue
      }
      let buf
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader()
        const chunks = []
        let totalBytes = 0
        let tooLarge = false
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            if (value) {
              totalBytes += value.byteLength
              if (totalBytes > MAX_BYTES) {
                tooLarge = true
                await reader.cancel().catch(() => {})
                break
              }
              chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
            }
          }
        } finally {
          try { reader.releaseLock() } catch { /* ignore */ }
        }
        if (tooLarge) {
          items.push({ index: t.index, url: t.url, ok: false, error: '图片超过 10MB 限制' })
          continue
        }
        buf = Buffer.concat(chunks, totalBytes)
      } else {
        buf = Buffer.from(await res.arrayBuffer())
      }
      if (buf.length === 0) {
        items.push({ index: t.index, url: t.url, ok: false, error: '图片内容为空' })
        continue
      }
      if (buf.length > MAX_BYTES) {
        items.push({ index: t.index, url: t.url, ok: false, error: `图片超过 10MB 限制（${buf.length} 字节）` })
        continue
      }
      const ext = extFromContentType(contentType, currentUrl)
      const filePath = join(dir, `zhimg-${hash}${ext}`)
      const tmpPath = join(dir, `zhimg-${hash}.${randomUUID()}.tmp`)
      try {
        writeFileSync(tmpPath, buf, { mode: 0o600 })
        try {
          renameSync(tmpPath, filePath)
        } catch {
          writeFileSync(filePath, buf, { mode: 0o600 })
        }
      } finally {
        try { rmSync(tmpPath, { force: true }) } catch { /* ignore */ }
      }
      items.push({
        index: t.index,
        url: t.url,
        ...(t.caption ? { caption: t.caption } : {}),
        ok: true,
        cached: false,
        localPath: filePath,
        contentType: contentType || 'image/jpeg',
        bytes: buf.length,
      })
    } catch (err) {
      items.push({
        index: t.index,
        url: t.url,
        ok: false,
        error: err?.name === 'AbortError' ? '下载超时（15s）' : (err?.message || '下载失败'),
      })
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    cacheDir: dir,
    requestedCount: targets.length,
    downloadedCount: items.filter((x) => x.ok).length,
    items,
    hint: '已将图片下载到本机临时缓存（24小时自动清理），可直接用 read_image 工具查看各 localPath。',
  }
}
