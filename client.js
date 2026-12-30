/**
 * dsh-zhihu-summary —— DSH 网页版客户端入口
 * 单一入口：设置 → 知乎总结 (settings.section)
 * 桌面端支持真实浏览器弹窗（CDP）直接登录/过验证并同步 Cookie；无图形界面环境自动降级为外链复制 + Cookie 导入。
 */
window.__ModuleLoader__.load({
  id: 'dsh-zhihu-summary',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement

    const PANEL_ID = 'dsh-zhihu-summary'
    const API = '/zhihu/api'
    const DEFAULT_RISK_URL = 'https://www.zhihu.com/account/unhuman?type=S6E3V1&need_login=true'

    const asJson = async (res) => {
      const text = await res.text()
      let data = null
      try { data = text ? JSON.parse(text) : null } catch { /* non-JSON */ }
      if (!res.ok) {
        const why = res.status === 401 ? '（未登录 / 未鉴权）' : res.status === 403 ? '（被宿主拦截）' : ''
        const err = new Error((data && (data.error || data.message)) || ('HTTP ' + res.status + why))
        if (data && typeof data === 'object') err.data = data
        throw err
      }
      if (!data || typeof data !== 'object') throw new Error('接口返回非 JSON 响应（HTTP ' + res.status + '）')
      if (data.ok === false) {
        const err = new Error(data.error || data.message || '操作失败')
        err.data = data
        throw err
      }
      return data
    }
    const jget = async (p) => asJson(await fetch(API + p, { credentials: 'same-origin' }))
    const jpost = async (p, body) => asJson(await fetch(API + p, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
    }))

    const copyText = async (text) => {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text)
          return true
        }
      } catch { /* fallback */ }
      try {
        const ta = document.createElement('textarea')
        ta.value = text
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        const ok = document.execCommand('copy')
        document.body.removeChild(ta)
        return ok
      } catch {
        return false
      }
    }

    const CSS = `
[data-lz-page]{display:flex;flex-direction:column;gap:16px;padding:4px 4px 16px;max-width:720px;color:var(--dsw-alias-label-primary,inherit);}
[data-lz-card]{background:var(--dsw-alias-bg-secondary,rgba(128,128,128,.08));border:1px solid var(--dsw-alias-border-primary,rgba(128,128,128,.2));border-radius:12px;padding:14px 16px;display:flex;flex-direction:column;gap:10px;}
[data-lz-h]{font-size:12px;font-weight:600;letter-spacing:.03em;color:var(--dsw-alias-label-tertiary,#9aa0a6);text-transform:uppercase;}
[data-lz-title]{font-size:18px;font-weight:600;margin:0;}
[data-lz-row]{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
[data-lz-grow]{flex:1;min-width:0;}
[data-lz-note]{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary,#9aa0a6);}
[data-lz-badge]{display:inline-flex;align-items:center;gap:6px;font-size:12px;padding:3px 9px;border-radius:999px;font-weight:500;}
[data-lz-badge="good"]{background:rgba(34,197,94,.15);color:#22c55e;}
[data-lz-badge="warn"]{background:rgba(245,158,11,.15);color:#f59e0b;}
[data-lz-badge="bad"]{background:rgba(239,68,68,.15);color:#ef4444;}
[data-lz-btn]{appearance:none;border:1px solid var(--dsw-alias-border-primary,rgba(128,128,128,.28));background:var(--dsw-alias-bg-primary,transparent);color:inherit;border-radius:8px;padding:6px 12px;font-size:12px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;gap:6px;text-decoration:none;transition:opacity .12s,background .12s;}
[data-lz-btn]:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.16));}
[data-lz-btn]:disabled{opacity:.5;cursor:not-allowed;}
[data-lz-btn="primary"]{background:#0066ff;border-color:#0066ff;color:#fff;}
[data-lz-btn="primary"]:hover{background:#0055d6;}
[data-lz-btn="danger"]{border-color:rgba(239,68,68,.45);color:#ef4444;}
[data-lz-input]{width:100%;box-sizing:border-box;border:1px solid var(--dsw-alias-border-primary,rgba(128,128,128,.28));background:var(--dsw-alias-bg-primary,rgba(0,0,0,.04));color:inherit;border-radius:8px;padding:7px 10px;font-size:13px;outline:none;}
[data-lz-input]:focus{border-color:#0066ff;}
[data-lz-grid]{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px;}
[data-lz-field]{display:flex;flex-direction:column;gap:4px;}
[data-lz-field] label{font-size:12px;font-weight:500;}
[data-lz-acc]{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-bg-primary,rgba(128,128,128,.06));border:1px solid var(--dsw-alias-border-primary,rgba(128,128,128,.16));}
[data-lz-qr]{width:180px;height:180px;border-radius:10px;background:#fff;padding:8px;box-sizing:border-box;border:1px solid rgba(128,128,128,.2);}
[data-lz-toast]{font-size:12px;padding:8px 12px;border-radius:8px;background:rgba(0,102,255,.14);color:#60a5fa;border:1px solid rgba(0,102,255,.3);}
[data-lz-toast="err"]{background:rgba(239,68,68,.14);color:#f87171;border-color:rgba(239,68,68,.3);}
`

    const ensureStyles = () => {
      if (typeof document === 'undefined') return
      const existing = document.getElementById('dsh-zhihu-summary-client-css')
      if (existing) {
        if (existing.textContent !== CSS) existing.textContent = CSS
        return
      }
      const el = document.createElement('style')
      el.id = 'dsh-zhihu-summary-client-css'
      el.textContent = CSS
      document.head.appendChild(el)
    }

    const SETTING_FIELDS = [
      { key: 'homeLimit', label: '主页推荐条数', note: '1–20 条（默认 10）', min: 1, max: 20 },
      { key: 'homeMaxChars', label: '主页单条字数上限', note: '1,000–100,000 字（默认 15,000）', min: 1000, max: 100000 },
      { key: 'hotQuestions', label: '热榜抓取问题数', note: '1–20 题（默认 5）', min: 1, max: 20 },
      { key: 'hotAnswersPerQuestion', label: '热榜每题回答数', note: '1–10 个（默认 3）', min: 1, max: 10 },
      { key: 'hotMaxChars', label: '热榜单回答字数上限', note: '1,000–100,000 字（默认 10,000）', min: 1000, max: 100000 },
      { key: 'yanxuanTrialMaxChars', label: '盐选试读每章字数上限', note: '3,000–100,000 字（默认 15,000）', min: 3000, max: 100000 },
      { key: 'readUrlMaxChars', label: '指定链接单次字数上限', note: '5,000–200,000 字（默认 60,000）', min: 5000, max: 200000 },
      { key: 'maxImagesPerItem', label: '单篇最多拉取图片数', note: '1–15 张（默认 4）', min: 1, max: 15 },
    ]

    function useZhihuState() {
      const [loading, setLoading] = React.useState(true)
      const [accounts, setAccounts] = React.useState([])
      const [activeId, setActiveId] = React.useState('')
      const [riskUrl, setRiskUrl] = React.useState(DEFAULT_RISK_URL)
      const [browserVerify, setBrowserVerify] = React.useState({ available: false, hasChromium: false, reason: '' })
      const [browserSession, setBrowserSession] = React.useState(null)
      const [settings, setSettings] = React.useState({
        homeLimit: 10,
        homeMaxChars: 15000,
        hotQuestions: 5,
        hotAnswersPerQuestion: 3,
        hotMaxChars: 10000,
        yanxuanTrialMaxChars: 15000,
        readUrlMaxChars: 60000,
        imageReadMode: 'index',
        maxImagesPerItem: 4,
      })
      const [toast, setToast] = React.useState(null)

      const flash = React.useCallback((msg, isErr) => {
        setToast({ msg, isErr: Boolean(isErr) })
      }, [])

      const refresh = React.useCallback(async () => {
        try {
          const data = await jget('/status')
          setAccounts(Array.isArray(data.accounts) ? data.accounts : [])
          setActiveId(data.activeId || '')
          if (data.riskUrl) setRiskUrl(data.riskUrl)
          if (data.browserVerify) setBrowserVerify(data.browserVerify)
          if (data.browserSession && data.browserSession.status === 'waiting') {
            setBrowserSession(data.browserSession)
          } else {
            setBrowserSession((prev) => (prev && prev.status === 'waiting' ? null : prev))
          }
          if (data.settings) setSettings(data.settings)
          if (data.storeError) flash(data.storeError, true)
        } catch (err) {
          flash('读取知乎插件状态失败：' + (err?.message || err), true)
        } finally {
          setLoading(false)
        }
      }, [flash])

      React.useEffect(() => { refresh() }, [refresh])

      const active = accounts.find((a) => a.id === activeId) || accounts.find((a) => a.active) || null
      return {
        loading,
        accounts,
        activeId,
        active,
        riskUrl,
        browserVerify,
        browserSession,
        setBrowserSession,
        settings,
        setSettings,
        toast,
        flash,
        refresh,
      }
    }

    function SettingsPanel() {
      ensureStyles()
      const {
        accounts,
        active,
        riskUrl,
        browserVerify,
        browserSession,
        setBrowserSession,
        settings,
        setSettings,
        toast,
        flash,
        refresh,
      } = useZhihuState()
      const [draft, setDraft] = React.useState(settings)
      const [saving, setSaving] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [cookieText, setCookieText] = React.useState('')
      const [qr, setQr] = React.useState(null)
      const pollRef = React.useRef(null)
      const pollInFlightRef = React.useRef(false)
      const pollFailRef = React.useRef(0)
      const pollSessionRef = React.useRef('')
      const bvPollRef = React.useRef(null)
      const bvInFlightRef = React.useRef(false)
      const bvFailRef = React.useRef(0)
      const mountedRef = React.useRef(true)

      const stopPolling = React.useCallback(() => {
        if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null }
        pollInFlightRef.current = false
        pollFailRef.current = 0
        pollSessionRef.current = ''
      }, [])

      const stopBrowserPoll = React.useCallback(() => {
        if (bvPollRef.current) { clearInterval(bvPollRef.current); bvPollRef.current = null }
        bvInFlightRef.current = false
        bvFailRef.current = 0
      }, [])

      React.useEffect(() => { setDraft(settings) }, [settings])
      React.useEffect(() => {
        mountedRef.current = true
        return () => {
          mountedRef.current = false
          stopPolling()
          stopBrowserPoll()
        }
      }, [stopPolling, stopBrowserPoll])

      React.useEffect(() => {
        if (!browserSession || browserSession.status !== 'waiting' || !browserSession.id) {
          stopBrowserPoll()
          return
        }
        const sid = browserSession.id
        stopBrowserPoll()
        bvPollRef.current = setInterval(async () => {
          if (!mountedRef.current || bvInFlightRef.current) return
          bvInFlightRef.current = true
          try {
            const res = await jget('/browser-verify/status?id=' + encodeURIComponent(sid))
            if (!mountedRef.current) return
            bvFailRef.current = 0
            const s = res.session
            if (!s || s.status === 'none') {
              stopBrowserPoll()
              setBrowserSession(null)
              return
            }
            if (s.status === 'waiting') {
              setBrowserSession(s)
              return
            }
            stopBrowserPoll()
            setBrowserSession(null)
            flash(s.message || '浏览器验证已结束', s.status === 'failed' || s.status === 'expired')
            refresh()
          } catch (err) {
            if (!mountedRef.current) return
            bvFailRef.current += 1
            if (bvFailRef.current >= 5) {
              stopBrowserPoll()
              flash('轮询浏览器验证状态连续失败：' + (err?.message || err), true)
            }
          } finally {
            bvInFlightRef.current = false
          }
        }, 1500)
        return () => stopBrowserPoll()
      }, [browserSession?.id, browserSession?.status, flash, refresh, setBrowserSession, stopBrowserPoll])

      const saveSettings = async (reset) => {
        setSaving(true)
        try {
          const res = await jpost('/config', reset ? { reset: true } : { settings: draft })
          setSettings(res.settings)
          setDraft(res.settings)
          flash(reset ? '已恢复默认配置' : '配置已保存并立即生效')
        } catch (err) {
          flash(err?.message || '保存失败', true)
        } finally {
          setSaving(false)
        }
      }

      const startQr = React.useCallback(async (usePrewarm = false) => {
        setBusy(true)
        stopPolling()
        try {
          const res = await jpost('/qr/start', {
            useChromiumPrewarm: Boolean(usePrewarm),
          })
          if (!mountedRef.current) return
          setQr(res)
          if (res.status === 'risk_control') {
            flash(res.message || '生成二维码前触发知乎安全验证，请复制验证链接或使用浏览器弹窗登录', true)
            return
          }
          flash(res.message || '请使用知乎 App 扫码')
          if (res.id && res.status === 'waiting') {
            const sessionId = res.id
            pollSessionRef.current = sessionId
            pollRef.current = setInterval(async () => {
              if (!mountedRef.current || pollInFlightRef.current || pollSessionRef.current !== sessionId) return
              pollInFlightRef.current = true
              try {
                const p = await jget('/qr/poll?id=' + encodeURIComponent(sessionId))
                if (!mountedRef.current || pollSessionRef.current !== sessionId) return
                pollFailRef.current = 0
                setQr((prev) => ({ ...(prev || {}), ...p }))
                if (p.status === 'succeeded') {
                  stopPolling()
                  flash('扫码登录成功')
                  refresh()
                } else if (p.status === 'risk_control') {
                  stopPolling()
                  flash(p.message || '扫码触发知乎安全验证，请复制验证链接或改用浏览器弹窗/Cookie 登录', true)
                } else if (p.status === 'expired' || p.status === 'failed' || p.status === 'none') {
                  stopPolling()
                  flash(p.message || '扫码结束', true)
                }
              } catch (err) {
                if (!mountedRef.current || pollSessionRef.current !== sessionId) return
                const payload = err?.data
                if (payload && typeof payload === 'object') {
                  setQr((prev) => ({ ...(prev || {}), ...payload }))
                  if (['succeeded', 'expired', 'failed', 'risk_control', 'none'].includes(payload.status)) {
                    stopPolling()
                    flash(payload.message || err.message || '扫码结束', true)
                    return
                  }
                }
                pollFailRef.current += 1
                if (pollFailRef.current >= 5) {
                  stopPolling()
                  flash('扫码状态轮询连续失败，已停止：' + (err?.message || err), true)
                }
              } finally {
                pollInFlightRef.current = false
              }
            }, 2500)
          }
        } catch (err) {
          if (mountedRef.current) flash(err?.message || '获取二维码失败', true)
        } finally {
          if (mountedRef.current) setBusy(false)
        }
      }, [flash, refresh, stopPolling])

      const startBrowserVerify = async (mode, accountId = '') => {
        setBusy(true)
        stopPolling()
        try {
          const res = await jpost('/browser-verify/start', { mode, accountId })
          setBrowserSession(res.session)
          flash(res.session?.message || '已弹出真实浏览器窗口，请在新窗口中操作')
        } catch (err) {
          flash(err?.message || '启动浏览器失败', true)
        } finally {
          setBusy(false)
        }
      }

      const completeBrowserVerify = async () => {
        if (!browserSession?.id) return
        setBusy(true)
        try {
          const res = await jpost('/browser-verify/complete', { id: browserSession.id })
          stopBrowserPoll()
          setBrowserSession(null)
          flash(res.session?.message || '已同步最新 Cookie')
          refresh()
        } catch (err) {
          flash(err?.message || '同步 Cookie 失败', true)
        } finally {
          setBusy(false)
        }
      }

      const cancelBrowserVerify = async () => {
        if (!browserSession?.id) return
        setBusy(true)
        try {
          await jpost('/browser-verify/cancel', { id: browserSession.id })
          stopBrowserPoll()
          setBrowserSession(null)
          flash('已关闭临时验证浏览器')
        } catch (err) {
          flash(err?.message || '关闭失败', true)
        } finally {
          setBusy(false)
        }
      }

      const copyVerifyUrl = async (targetUrl) => {
        const u = targetUrl || riskUrl || DEFAULT_RISK_URL
        const ok = await copyText(u)
        flash(ok ? '已复制知乎官方验证链接，请在外置浏览器打开完成验证；若仍受限请顺手复制浏览器 Cookie 粘贴导入。' : '复制失败：' + u, !ok)
      }

      const importCookie = async () => {
        if (!cookieText.trim()) return flash('请先粘贴包含 z_c0 的 Cookie', true)
        setBusy(true)
        try {
          const res = await jpost('/cookie-login', { cookie: cookieText.trim() })
          setCookieText('')
          flash('Cookie 登录成功：' + (res.account?.name || ''))
          refresh()
        } catch (err) {
          flash(err?.message || 'Cookie 导入失败', true)
        } finally {
          setBusy(false)
        }
      }

      const runAction = async (path, body, okMsg) => {
        setBusy(true)
        try {
          await jpost(path, body || {})
          flash(okMsg)
          refresh()
        } catch (err) {
          flash(err?.message || '操作失败', true)
        } finally {
          setBusy(false)
        }
      }

      const isPausedBlock = (b) => Boolean(b && (b.code === 'LOGIN_REQUIRED' || b.code === 'RATE_LIMITED'))
      const activePaused = isPausedBlock(active && active.blocked)
      const badgeTone = !active ? 'warn' : (active.blocked ? 'bad' : 'good')
      const badgeText = !active
        ? '未登录'
        : (active.blocked
            ? ((activePaused ? '请求已暂停：' : '上次触发风控：') + (active.blocked.message || (activePaused ? active.blocked.code : '建议先人机验证')))
            : ('已登录：' + active.name + (active.isVip ? '（盐选会员）' : '')))

      return h('div', { 'data-lz-page': '' },
        h('div', { 'data-lz-row': '' },
          h('h3', { 'data-lz-title': '', 'data-lz-grow': '' }, '知乎总结插件设置'),
          h('button', { 'data-lz-btn': '', disabled: busy, onClick: refresh }, '刷新状态')
        ),
        toast && h('div', { 'data-lz-toast': toast.isErr ? 'err' : '' }, toast.msg),

        /* 1. 抓取与字数上限设置 */
        h('div', { 'data-lz-card': '' },
          h('div', { 'data-lz-row': '' },
            h('div', { 'data-lz-h': '', 'data-lz-grow': '' }, '抓取条数与字数上限'),
            h('button', { 'data-lz-btn': '', disabled: saving, onClick: () => saveSettings(true) }, '恢复默认'),
            h('button', { 'data-lz-btn': 'primary', disabled: saving, onClick: () => saveSettings(false) }, saving ? '保存中…' : '保存设置')
          ),
          h('div', { 'data-lz-grid': '' },
            h('div', { 'data-lz-field': '' },
              h('label', null, '正文读图模式'),
              h('select', {
                'data-lz-input': '',
                value: draft.imageReadMode || 'index',
                onChange: (e) => setDraft((prev) => ({ ...prev, imageReadMode: e.target.value })),
              },
                h('option', { value: 'index' }, '按需读图（默认，保留 [图N] 索引）'),
                h('option', { value: 'auto' }, '自动拉图（读单篇链接自动下载前 N 张）'),
                h('option', { value: 'off' }, '关闭读图（纯文字，仍还原数学公式）')
              ),
              h('div', { 'data-lz-note': '' }, '按需模式省流量，聊天时也可临时要求 AI 看图')
            ),
            SETTING_FIELDS.map((f) => h('div', { key: f.key, 'data-lz-field': '' },
              h('label', null, f.label),
              h('input', {
                'data-lz-input': '',
                type: 'number',
                min: f.min,
                max: f.max,
                value: draft[f.key] ?? '',
                onChange: (e) => setDraft((prev) => ({ ...prev, [f.key]: e.target.value })),
              }),
              h('div', { 'data-lz-note': '' }, f.note)
            ))
          )
        ),

        /* 2. 账号状态与管理 */
        h('div', { 'data-lz-card': '' },
          h('div', { 'data-lz-row': '' },
            h('div', { 'data-lz-h': '', 'data-lz-grow': '' }, '知乎账号管理'),
            h('span', { 'data-lz-badge': badgeTone }, badgeText)
          ),
          h('div', { 'data-lz-row': '' },
            h('button', { 'data-lz-btn': 'primary', disabled: busy, onClick: () => startQr(false) }, '扫码登录'),
            browserVerify.available && h('button', { 'data-lz-btn': '', disabled: busy, onClick: () => startBrowserVerify('login') }, '浏览器弹窗登录'),
            browserVerify.hasChromium && h('button', { 'data-lz-btn': '', disabled: busy, onClick: () => startQr(true) }, '预热扫码'),
            h('button', { 'data-lz-btn': '', disabled: busy, onClick: () => copyVerifyUrl(active?.blocked?.redirect || riskUrl) }, '复制验证链接'),
            active && h('button', { 'data-lz-btn': '', disabled: busy, onClick: () => runAction('/account/check', {}, '账号连通正常') }, '检测连通性'),
            active && active.blocked && h('button', { 'data-lz-btn': '', disabled: busy, onClick: () => runAction('/account/unblock', { id: active.id }, activePaused ? '已解除暂停标记' : '已清除风控标记') }, activePaused ? '解除暂停' : '清除风控标记')
          ),
          !browserVerify.available && h('div', { 'data-lz-note': '' },
            '提示：当前环境无桌面浏览器窗口（如手机端），遇到人机验证请点「复制验证链接」在外置浏览器打开，或在下方粘贴最新 Cookie 刷新登录态。'
          ),
          qr && qr.qrDataUrl && h('div', { 'data-lz-row': '' },
            h('img', { 'data-lz-qr': '', src: qr.qrDataUrl, alt: '知乎扫码登录' }),
            h('div', { 'data-lz-grow': '', 'data-lz-note': '' }, qr.message || '请打开知乎 App 扫描二维码')
          ),
          qr && qr.status === 'risk_control' && h('div', { 'data-lz-card': '', style: { padding: '12px', gap: '8px' } },
            h('div', { style: { fontWeight: 600, fontSize: '13px' } }, '扫码前触发知乎安全验证'),
            h('div', { 'data-lz-note': '' }, qr.message || '可复制官方验证链接在外置浏览器处理，或直接使用浏览器弹窗/Cookie 导入。'),
            h('div', { 'data-lz-row': '' },
              browserVerify.available && h('button', { 'data-lz-btn': 'primary', disabled: busy, onClick: () => startBrowserVerify('login') }, '改用浏览器弹窗登录'),
              h('button', { 'data-lz-btn': '', onClick: () => copyVerifyUrl(qr.riskUrl) }, '复制验证链接'),
              h('button', { 'data-lz-btn': '', onClick: () => setQr(null) }, '收起')
            )
          ),
          browserSession && browserSession.status === 'waiting' && h('div', { 'data-lz-card': '', style: { padding: '12px', gap: '8px' } },
            h('div', { 'data-lz-row': '' },
              h('div', { style: { fontWeight: 600, fontSize: '13px' }, 'data-lz-grow': '' },
                browserSession.mode === 'login' ? '真实浏览器登录中…' : `真实浏览器过验证中（${browserSession.accountName || '当前账号'}）…`
              ),
              h('button', { 'data-lz-btn': 'primary', disabled: busy, onClick: completeBrowserVerify }, '我已完成，同步 Cookie'),
              h('button', { 'data-lz-btn': '', disabled: busy, onClick: cancelBrowserVerify }, '取消并关闭窗口')
            ),
            h('div', { 'data-lz-note': '' },
              browserSession.message || '已在本机弹出真实 Chrome/Edge 窗口并直连知乎官方域名（不经过 DSH 同源代理）。完成验证或登录后会自动吸回最新 Cookie 并关闭窗口，也可手动点击上方「同步 Cookie」。'
            )
          ),
          accounts.length > 0 && h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
            accounts.map((a) => h('div', { key: a.id, 'data-lz-acc': '' },
              h('div', { 'data-lz-grow': '' },
                h('div', { style: { fontSize: '13px', fontWeight: 500 } }, a.name + (a.isVip ? ' · 盐选' : '') + (a.active ? '（当前）' : '')),
                h('div', { 'data-lz-note': '' }, a.blocked ? ((isPausedBlock(a.blocked) ? '请求已暂停：' : '上次触发风控：') + (a.blocked.message || '建议先验证')) : (a.urlToken ? '@' + a.urlToken : a.id))
              ),
              h('div', { 'data-lz-row': '' },
                !a.active && h('button', { 'data-lz-btn': '', disabled: busy, onClick: () => runAction('/account/switch', { id: a.id }, '已切换账号：' + a.name) }, '切换'),
                browserVerify.available
                  ? h('button', { 'data-lz-btn': a.blocked ? 'primary' : '', disabled: busy, onClick: () => startBrowserVerify('account', a.id) }, '浏览器过验证')
                  : h('button', { 'data-lz-btn': a.blocked ? 'primary' : '', disabled: busy, onClick: () => copyVerifyUrl(a.blocked?.redirect || riskUrl) }, '复制验证链接'),
                h('button', { 'data-lz-btn': 'danger', disabled: busy, onClick: () => runAction('/account/delete', { id: a.id }, '已删除账号：' + a.name) }, '删除')
              )
            ))
          ),
          h('div', { 'data-lz-field': '' },
            h('label', null, '粘贴 Cookie 导入（需含 z_c0）'),
            h('div', { 'data-lz-row': '' },
              h('input', {
                'data-lz-input': '',
                style: { flex: 1, minWidth: '180px' },
                type: 'password',
                placeholder: '粘贴浏览器请求头中的 Cookie 字符串…',
                value: cookieText,
                onChange: (e) => setCookieText(e.target.value),
              }),
              h('button', { 'data-lz-btn': 'primary', disabled: busy, onClick: importCookie }, '验证并保存')
            )
          )
        )
      )
    }

    const ZHIHU_QUICK_PROMPTS = [
      {
        id: 'hot',
        label: '总结知乎热榜',
        detail: '拉取当前热榜问题与高赞回答',
        group: { name: 'feed', label: '信息流与搜索' },
        prompt: '帮我调用 zhihu_feed（source: "hot"）读取当前知乎热榜及高赞回答，按话题做结构化总结。',
      },
      {
        id: 'home',
        label: '总结主页推荐',
        detail: '拉取我的知乎主页推荐流',
        group: { name: 'feed', label: '信息流与搜索' },
        prompt: '帮我调用 zhihu_feed（source: "home"）读取我的知乎主页推荐流并总结重点。',
      },
      {
        id: 'follow',
        label: '查看关注动态',
        detail: '看关注答主近期新内容',
        group: { name: 'feed', label: '信息流与搜索' },
        prompt: '帮我调用 zhihu_feed（source: "follow"）看看我关注的知乎答主最近发了什么值得看的内容。',
      },
      {
        id: 'notifications',
        label: '汇总通知与回复',
        detail: '整理最近的评论与回复消息',
        group: { name: 'feed', label: '信息流与搜索' },
        prompt: '帮我调用 zhihu_feed（source: "notifications", category: "comments"）汇总我最近的知乎评论与回复，按需要回复的程度分类。',
      },
      {
        id: 'search',
        label: '搜索知乎内容',
        detail: '按关键词搜高赞回答与文章',
        group: { name: 'feed', label: '信息流与搜索' },
        prompt: '帮我调用 zhihu_search 搜索知乎关于「」的高赞回答与文章，整理核心观点。',
        fillKeyword: true,
        hint: '请在「」中填入关键词后发送',
      },
      {
        id: 'read',
        label: '总结知乎链接',
        detail: '读回答 / 文章 / 问题 / 想法正文',
        group: { name: 'read', label: '阅读、讨论与评估' },
        prompt: '帮我调用 zhihu_read 读取并总结这个知乎链接：',
        acceptUrl: true,
        hint: '请在末尾粘贴知乎链接后发送',
      },
      {
        id: 'evaluate',
        label: '评估收藏夹 / 盐选',
        detail: '试读判断是否值得看',
        group: { name: 'read', label: '阅读、讨论与评估' },
        prompt: '帮我调用 zhihu_read（mode: "evaluate"）评估这个收藏夹或盐选作品值不值得读：',
        acceptUrl: true,
        hint: '请在末尾粘贴链接或盐选小说名后发送',
      },
      {
        id: 'discussion',
        label: '看问题高赞与评论',
        detail: '抓问题回答列表或热评楼中楼',
        group: { name: 'read', label: '阅读、讨论与评估' },
        prompt: '帮我调用 zhihu_discussion 读取这个问题的高赞回答和热门评论，整理各方核心观点：',
        acceptUrl: true,
        hint: '请在末尾粘贴知乎问题或回答链接后发送',
      },
      {
        id: 'member',
        label: '分析答主主页',
        detail: '查看简介、近期动态与代表作',
        group: { name: 'read', label: '阅读、讨论与评估' },
        prompt: '帮我调用 zhihu_member 查看这位知乎答主的主页简介与代表作高赞回答：',
        acceptUrl: true,
        hint: '请在末尾粘贴答主主页链接或 urlToken 后发送',
      },
      {
        id: 'collection',
        label: '整理我的收藏夹',
        detail: '列出收藏夹并梳理建议（修改前先确认）',
        group: { name: 'manage', label: '收藏与草稿箱' },
        prompt: '帮我调用 zhihu_collection 列出我的知乎收藏夹，按主题帮我梳理整理建议（修改前先和我确认）。',
      },
      {
        id: 'draft-answer',
        label: '写回答存草稿箱',
        detail: '保存为回答草稿，绝不自动发布',
        group: { name: 'manage', label: '收藏与草稿箱' },
        prompt: '帮我针对这个知乎问题写一份回答，并用 zhihu_draft（kind: "answer"）保存到草稿箱（不要公开发布）：',
        acceptUrl: true,
        hint: '请在末尾粘贴知乎问题链接后发送',
      },
      {
        id: 'draft-article',
        label: '写专栏存草稿箱',
        detail: '保存为专栏文章草稿，绝不自动发布',
        group: { name: 'manage', label: '收藏与草稿箱' },
        prompt: '帮我写一篇知乎专栏文章，并用 zhihu_draft（kind: "article"）保存到草稿箱（不要公开发布），主题/要求：',
        acceptUrl: true,
        hint: '请在末尾填写文章主题或草稿链接后发送',
      },
    ]

    function ZhihuCommandIcon(props) {
      const size = (props && props.size) || 14
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: '1.8',
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      },
        h('path', { d: 'M4 5.5h8.5' }),
        h('path', { d: 'M8.5 5.5v13' }),
        h('path', { d: 'M4 11.5h8.5' }),
        h('path', { d: 'M8.5 13.5l3.5 4.5' }),
        h('rect', { x: '14.5', y: '6.5', width: '5.5', height: '11', rx: '1.2' })
      )
    }

    function extractZhihuUrl(text) {
      const raw = String(text || '')
      const m = raw.match(/https?:\/\/[^\s<>"'\])）】」》”’]+/i) ||
        raw.match(/(?:^|[\s（(【「《"'])((?:[A-Za-z0-9-]+\.)*zhihu\.com\/[^\s<>"'\])）】」》”’]+|zhihu\.app\.link\/[^\s<>"'\])）】」》”’]+)/i)
      if (!m) return ''
      const candidate = (m[1] || m[0]).replace(/[.,;:!?，。；：！？）)】」》”’]+$/, '')
      const u = /^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`
      return /(?:^https?:\/\/(?:[^/]+\.)?zhihu\.com\/|^https?:\/\/zhihu\.app\.link\/)/i.test(u) ? u : ''
    }

    function mergePromptWithDraft(tpl, existing) {
      const cur = String(existing || '').trim()
      if (!cur) return tpl.prompt
      if (tpl.acceptUrl) {
        const zhUrl = extractZhihuUrl(cur)
        if (zhUrl) return tpl.prompt + zhUrl
      }
      if (tpl.fillKeyword && !cur.includes('\n') && cur.length <= 80) {
        return tpl.prompt.replace('「」', `「${cur}」`)
      }
      return `${cur}\n${tpl.prompt}`
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const slots = (ctx && typeof ctx.get === 'function' ? ctx.get('slots') : undefined) || (ctx && ctx.slots)
        if (!slots) return
        ensureStyles()

        const stop = slots.inject('settings.section', () => slots.register(
          { name: 'settings.section', id: PANEL_ID, order: 55, label: '知乎总结' },
          () => h(SettingsPanel)
        ))

        if (ctx && typeof ctx.inject === 'function') {
          ctx.inject(['commandUi', 'sessions', 'conversation'], (scope) => {
            const commandUi = typeof scope.get === 'function' ? scope.get('commandUi') : scope.commandUi
            const sessions = typeof scope.get === 'function' ? scope.get('sessions') : scope.sessions
            const conversation = typeof scope.get === 'function' ? scope.get('conversation') : scope.conversation
            if (!commandUi || typeof commandUi.register !== 'function') return

            const disposeCmd = commandUi.register({
              name: 'zhihu',
              label: () => '知乎',
              description: () => '一键填入知乎常用提示词（热榜 / 主页 / 链接 / 盐选 / 讨论 / 草稿）',
              icon: ZhihuCommandIcon,
              available: () => true,
              ui: {
                kind: 'popupSelect',
                searchMode: 'substring',
                searchLabels: () => ({
                  placeholder: '搜索知乎快捷提示词（热榜 / 链接 / 盐选 / 评论 / 草稿…）',
                  empty: '暂无可用提示词',
                  noResults: '没有匹配的知乎指令',
                }),
                options: async () => ZHIHU_QUICK_PROMPTS.map((item) => ({
                  id: item.id,
                  label: item.label,
                  detail: item.detail,
                  group: item.group,
                })),
                onSelect: async (option, session) => {
                  const tpl = ZHIHU_QUICK_PROMPTS.find((item) => item.id === option?.id)
                  if (!tpl) return
                  setTimeout(() => {
                    try {
                      const actx = sessions && typeof sessions.scope === 'function' ? sessions.scope(session.sessionId) : undefined
                      const shell = actx && conversation && conversation.input && typeof conversation.input.for === 'function'
                        ? conversation.input.for(actx)
                        : null
                      if (shell && typeof shell.setDraft === 'function') {
                        let existing = ''
                        try {
                          if (typeof shell.projection?.clipboardText === 'string') existing = shell.projection.clipboardText
                        } catch { /* ignore */ }
                        const nextText = mergePromptWithDraft(tpl, existing)
                        shell.setDraft(nextText)
                        if (typeof shell.focus === 'function') shell.focus()
                        if (tpl.hint && !existing.trim() && typeof shell.notify === 'function') {
                          shell.notify('info', tpl.hint)
                        }
                        return
                      }
                    } catch { /* fallback to clipboard */ }
                    copyText(tpl.prompt)
                  }, 0)
                },
              },
            })

            if (typeof scope.effect === 'function') {
              scope.effect(() => () => {
                try { if (typeof disposeCmd === 'function') disposeCmd() } catch { /* ignore */ }
              })
            }
          })
        }

        if (ctx && typeof ctx.effect === 'function') {
          ctx.effect(() => () => {
            try { if (typeof stop === 'function') stop() } catch { /* ignore */ }
          })
        }
      },
    }
  },
})
