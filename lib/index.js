import { loadHostDeps } from './hostdeps.mjs'
import {
  ZhihuError,
  checkActiveAccountHealth,
  disposeBrowserVerifySession,
  downloadZhihuImages,
  evaluateTarget,
  extractUrlFromText,
  fetchComments,
  fetchFollowMoments,
  fetchHomeFeed,
  fetchHotList,
  fetchMemberProfile,
  fetchNotifications,
  fetchQuestionAnswers,
  fetchUserCollections,
  getLatestQrAttempt,
  getRiskVerificationUrl,
  manageAnswerDraft,
  manageArticleDraft,
  manageCollectionItems,
  pollQrLogin,
  readZhihuUrl,
  searchZhihu,
  startQrLogin,
  verifyAndSaveCookieString,
} from './zhihu-api.js'
import {
  getActiveAccount,
  listPublicAccounts,
  readSettings,
  readStoreSafe,
  removeAccount,
  setAccountBlocked,
  switchAccount,
} from './store.js'
import { registerWebConsole } from './web-console.js'

export const name = 'dsh-zhihu-summary'

const { defineTool } = await loadHostDeps()

const safeJson = (v) => {
  if (v === undefined || v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v
  try { return JSON.parse(JSON.stringify(v)) } catch { return String(v) }
}

const textOutput = {
  schema: { type: 'object', properties: {}, additionalProperties: true },
  render: (_args, value) => [{
    type: 'text',
    text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
  }],
}

function formatToolError(err) {
  if (err instanceof ZhihuError) {
    const riskUrl = err.code === 'RISK_CONTROL' ? (err.detail?.redirect || getRiskVerificationUrl()) : undefined
    return {
      ok: false,
      errorCode: err.code,
      message: err.message,
      ...(riskUrl ? { riskUrl } : {}),
      hint: err.code === 'RISK_CONTROL'
        ? `触发知乎风控：请打开验证链接 ${riskUrl}，或在网页端「设置 → 知乎总结」/ 手机端「知乎账号与设置」面板处理后重试。`
        : '请在网页端「设置 → 知乎总结」或手机端「知乎账号与设置」面板登录或切换知乎账号。',
    }
  }
  return { ok: false, errorCode: 'UNKNOWN', message: err?.message || String(err) }
}

function isPausedBlock(blocked) {
  return Boolean(blocked && ['LOGIN_REQUIRED', 'RATE_LIMITED'].includes(blocked.code))
}

function accountSnapshot(extra = {}) {
  const { store, error: storeError } = readStoreSafe()
  const accounts = listPublicAccounts(store)
  const active = getActiveAccount(store)
  const cfg = readSettings()
  const statusText = storeError
    ? storeError
    : !active
      ? '未登录知乎账号'
      : (active.blocked
          ? `${isPausedBlock(active.blocked) ? '请求已暂停' : '上次触发风控'}：${active.blocked.message || '建议先人机验证'}`
          : `当前账号：${active.name}${active.isVip ? '（盐选会员）' : ''}`)
  const accountList = accounts.map((a) => ({
    title: a.name,
    subtitle: a.blocked
      ? `${isPausedBlock(a.blocked) ? '请求已暂停' : '上次触发风控'}：${a.blocked.message || '建议先验证'}`
      : (a.urlToken ? `@${a.urlToken}` : '点击切换到此账号'),
    trailing: a.active ? '当前使用' : '切换',
    icon: a.active ? 'check' : 'user',
    tone: a.blocked ? 'bad' : (a.active ? 'good' : 'info'),
    action: { id: 'switchAccount', args: { id: a.id } },
  }))
  const qr = getLatestQrAttempt()
  return {
    loggedIn: Boolean(active?.cookies?.z_c0),
    activeId: active?.id || '',
    activeName: active?.name || '未登录',
    statusTone: storeError ? 'bad' : (!active ? 'warn' : (active.blocked ? 'bad' : 'good')),
    statusText,
    ...(storeError ? { storeError } : {}),
    riskUrl: getRiskVerificationUrl(),
    accountCount: String(accounts.length),
    limitsSummary: `主页${cfg.homeLimit}条(${cfg.homeMaxChars}字) · 热榜${cfg.hotQuestions}×${cfg.hotAnswersPerQuestion} · 盐选试读${cfg.yanxuanTrialMaxChars}字 · 链接${cfg.readUrlMaxChars}字 · 读图:${cfg.imageReadMode === 'auto' ? `自动(${cfg.maxImagesPerItem}张)` : (cfg.imageReadMode === 'off' ? '关' : '按需')}`,
    accountList,
    qrImage: qr?.qrDataUrl || null,
    qrHint: qr?.message || '点击「扫码登录」生成二维码，或先复制知乎 Cookie 再点「导入剪贴板Cookie」。',
    ...extra,
  }
}

function extractZhihuCandidate(text) {
  const url = extractUrlFromText(text)
  if (/^https?:\/\//i.test(url) && /(zhihu\.com|zhuanlan\.zhihu\.com|zhihu\.app\.link)/i.test(url)) return url
  return ''
}

function copyRiskUrlEffect() {
  return { copy: getRiskVerificationUrl(), toast: '已复制知乎验证链接，请用浏览器打开' }
}

export async function apply(ctx) {
  ctx.inject(['tools'], (c) => {
    const reg = (spec) => c.tools.register(defineTool({
      ...spec,
      output: spec.output || textOutput,
      async execute(args, exec) {
        try {
          return safeJson(await spec.execute(args || {}, exec))
        } catch (err) {
          return safeJson(formatToolError(err))
        }
      },
    }))

    reg({
      name: 'zhihu_account',
      description: '查看当前知乎登录状态、已保存账号列表、风控状态与抓取设置。',
      parameters: {},
      async execute() {
        const { store, error: storeError } = readStoreSafe()
        const snap = accountSnapshot()
        return {
          ok: true,
          loggedIn: snap.loggedIn,
          activeName: snap.activeName,
          statusText: snap.statusText,
          ...(storeError ? { storeError } : {}),
          settings: readSettings(),
          accounts: listPublicAccounts(store),
        }
      },
    })

    reg({
      name: 'zhihu_feed',
      description: '读取知乎信息流或通知收件箱（自动过滤广告与付费内容）：source="home"（主页推荐）/ "hot"（热榜及高赞回答）/ "follow"（关注动态）/ "notifications"（通知收件箱，默认跨页过滤评论与回复）。',
      parameters: {
        source: { type: 'string', required: true, enum: ['home', 'hot', 'follow', 'notifications'], description: '信息流类型：home / hot / follow / notifications。' },
        limit: { type: 'number', description: 'home/follow/notifications 返回条数（1-20），省略遵循设置或默认值。' },
        cursor: { type: 'string', description: 'follow 翻页游标（nextCursor）。' },
        offset: { type: 'string', description: 'notifications 翻页游标（nextOffset）。' },
        topQuestions: { type: 'number', description: 'hot 热榜题数（1-20），省略遵循设置。' },
        answersPerQuestion: { type: 'number', description: 'hot 每题回答数（1-10），省略遵循设置。' },
        fetchFull: { type: 'boolean', description: 'follow 是否自动补全较短摘要正文，默认 true。' },
        category: { type: 'string', enum: ['comments', 'all', 'invites', 'likes', 'follows', 'summary'], description: 'notifications 分类，默认 comments。' },
        unreadOnly: { type: 'boolean', description: 'notifications 是否仅未读，默认 false。' },
      },
      async execute(args) {
        const cfg = readSettings()
        const src = String(args.source || '').trim().toLowerCase()
        if (src === 'home') {
          const data = await fetchHomeFeed({
            limit: Number(args.limit) || cfg.homeLimit,
            fetchFull: true,
            maxChars: cfg.homeMaxChars,
          })
          return { ok: true, ...data }
        }
        if (src === 'hot') {
          const data = await fetchHotList({
            topQuestions: Number(args.topQuestions) || cfg.hotQuestions,
            answersPerQuestion: Number(args.answersPerQuestion) || cfg.hotAnswersPerQuestion,
            maxChars: cfg.hotMaxChars,
          })
          return { ok: true, ...data }
        }
        if (src === 'follow') {
          const data = await fetchFollowMoments({
            limit: args.limit,
            cursor: args.cursor || args.offset,
            fetchFull: args.fetchFull !== false,
          })
          return { ok: true, ...data }
        }
        if (src === 'notifications') {
          const data = await fetchNotifications({
            category: args.category || 'comments',
            limit: args.limit,
            offset: args.offset || args.cursor,
            unreadOnly: Boolean(args.unreadOnly),
          })
          return { ok: true, ...data }
        }
        throw new ZhihuError('BAD_INPUT', `不支持的 source：${args.source || '(空)'}，可选 home / hot / follow / notifications`)
      },
    })

    reg({
      name: 'zhihu_search',
      description: '按关键词搜索知乎回答、文章、问题或用户（签名 v4 search_v3；结果均带 authorUrlToken/urlToken 供调用 zhihu_member）。',
      parameters: {
        query: { type: 'string', required: true, description: '搜索关键词或知乎用户昵称。' },
        type: { type: 'string', enum: ['general', 'people'], description: '搜索类型：general（默认，综合搜索回答/文章/问题及匹配用户）/ people（专门按昵称搜索知乎用户）。' },
        limit: { type: 'number', description: '返回条数（1-20），默认 10。' },
        offset: { type: 'number', description: '分页偏移量，默认 0。' },
      },
      async execute(args) {
        const data = await searchZhihu(String(args.query || ''), {
          type: args.type,
          limit: args.limit,
          offset: args.offset,
        })
        return { ok: true, ...data }
      },
    })

    reg({
      name: 'zhihu_read',
      description: '读取知乎单个链接的正文、配图索引（[图N]）与高赞评论，或评估收藏夹/专栏/盐选作品值不值得读。长文返回 truncated=true 时可传 offset=nextOffset 分段续读。',
      parameters: {
        target: { type: 'string', required: true, description: '知乎回答/文章/问题/想法/收藏夹/专栏/盐选链接或短链，或盐选作品名关键词。' },
        mode: { type: 'string', enum: ['url', 'evaluate'], description: '模式：url（默认，读链接正文；收藏夹/专栏/盐选链接会自动评估）/ evaluate（评估收藏夹、专栏或盐选作品）。' },
        offset: { type: 'number', description: '仅 mode="url" 分段续读起始字符偏移量，默认 0。' },
        maxChars: { type: 'number', description: '单次最大返回字数（url 默认遵循设置 60000，evaluate 试读默认遵循设置 15000）。' },
        withImages: { type: 'string', enum: ['off', 'index', 'auto'], description: '仅 mode="url" 临时覆盖读图模式：index（保留[图N]与图片清单）/ auto（自动下载前N张）/ off（纯文字）。' },
      },
      async execute(args) {
        const cfg = readSettings()
        const raw = String(args.target || args.url || '').trim()
        const isUrlLike = /^https?:\/\//i.test(raw) || /(zhihu\.com|zhihu\.app\.link)/i.test(raw)
        if (args.mode === 'evaluate' || (raw && !isUrlLike)) {
          const data = await evaluateTarget(raw, {
            yanxuanTrialMaxChars: args.maxChars || cfg.yanxuanTrialMaxChars,
          })
          return { ok: true, ...data }
        }
        const data = await readZhihuUrl(raw, {
          offset: args.offset,
          maxChars: args.maxChars || cfg.readUrlMaxChars,
          withImages: args.withImages,
        })
        return { ok: true, ...data }
      },
    })

    reg({
      name: 'zhihu_discussion',
      description: '分页读取问题下的回答列表（mode="answers"），或读取回答/文章/想法/问题的评论区及楼中楼回复（mode="comments"，每页 9 条主评；传入主评 ID 且 type="comment" 时每页 20 条展开完整楼中楼）。',
      parameters: {
        target: { type: 'string', required: true, description: '知乎链接或纯数字 ID；展开楼中楼时传主评论 ID（配合 mode="comments", type="comment"）。' },
        mode: { type: 'string', required: true, enum: ['answers', 'comments'], description: 'answers（问题下回答列表）/ comments（评论区与楼中楼）。' },
        type: { type: 'string', enum: ['answer', 'article', 'pin', 'question', 'comment'], description: '仅 mode="comments" 且 target 为纯 ID 时指定类型，默认 answer；展开楼中楼传 comment。' },
        order: { type: 'string', description: '排序：answers 支持 default（热度）/ updated（最新）；comments 支持 normal（热评）/ ts（最新，楼中楼默认）。' },
        cursor: { type: 'string', description: 'answers 翻页游标（nextCursor）。' },
        offset: { type: 'string', description: 'comments 翻页游标（nextOffset）。' },
        limit: { type: 'number', description: '仅 mode="answers" 每页条数（1-20），默认 10。' },
        maxChars: { type: 'number', description: '仅 mode="answers" 单条回答字数上限，默认遵循热榜设置。' },
        includePaid: { type: 'boolean', description: '仅 mode="answers" 是否包含盐选付费回答，默认 false。' },
      },
      async execute(args) {
        const mode = String(args.mode || '').trim().toLowerCase()
        if (mode === 'answers') {
          const data = await fetchQuestionAnswers(String(args.target || ''), {
            order: args.order,
            limit: args.limit,
            cursor: args.cursor || args.offset,
            maxChars: args.maxChars,
            includePaid: Boolean(args.includePaid),
          })
          return { ok: true, ...data }
        }
        if (mode === 'comments') {
          const data = await fetchComments(String(args.target || ''), {
            type: args.type,
            order: args.order,
            offset: args.offset || args.cursor,
          })
          return { ok: true, ...data }
        }
        throw new ZhihuError('BAD_INPUT', `不支持的 mode：${args.mode || '(空)'}，可选 answers / comments`)
      },
    })

    reg({
      name: 'zhihu_member',
      description: '读取指定知乎用户的主页简介、获赞/关注统计，以及近期动态与代表作回答列表（支持直接传 urlToken、主页链接或答主昵称；若之前已从回答/评论拿到 authorUrlToken 请优先直接传入）。',
      parameters: {
        target: { type: 'string', required: true, description: '知乎用户 urlToken（如回答返回的 authorUrlToken）、主页链接（/people/xxx）或用户昵称。' },
        sortBy: { type: 'string', enum: ['voteups', 'created'], description: '回答排序：voteups（按赞同数，默认）/ created（最新发布）。' },
        limit: { type: 'number', description: '抓取条数（1-20），默认 10。' },
        offset: { type: 'number', description: '分页偏移量，默认 0。' },
        maxChars: { type: 'number', description: '单条内容最大字数，默认 4000。' },
      },
      async execute(args) {
        const data = await fetchMemberProfile(String(args.target || ''), {
          sortBy: args.sortBy,
          limit: args.limit,
          offset: args.offset,
          maxChars: args.maxChars,
        })
        return { ok: true, ...data }
      },
    })

    reg({
      name: 'zhihu_collection',
      description: '列出或读取知乎收藏夹，或向指定收藏夹批量添加/取消收藏（内置 2.4–3.8 秒防风控间隔；修改收藏前请先向用户确认目标条目）。',
      parameters: {
        action: { type: 'string', enum: ['list', 'items', 'add', 'remove'], description: '操作：list（默认，列收藏夹）/ items（读条目；省略 action 但传了 collectionId 自动视为 items）/ add / remove。' },
        collectionId: { type: 'string', description: '收藏夹 ID、链接或名称（如 "待看"）；items/add/remove 必填。' },
        urlToken: { type: 'string', description: '可选，其他知乎用户的 urlToken（仅 list/items）。' },
        items: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string', required: true, description: '回答/文章的纯数字 ID 或完整知乎链接。' },
              type: { type: 'string', enum: ['answer', 'article'], description: '条目类型：answer（回答，默认）或 article（专栏文章）。' },
            },
          },
          description: '仅 add/remove 必填：目标条目对象数组，如 [{ "id": "回答/文章ID或链接", "type": "answer" }]。',
        },
        offset: { type: 'number', description: '分页偏移量（list/items），默认 0。' },
        limit: { type: 'number', description: '每页条数 1–20（items），默认 20。' },
        maxChars: { type: 'number', description: '单条正文最大字数（items），默认 4000。' },
        intervalMinMs: { type: 'number', description: 'add/remove 最小间隔毫秒数，默认 2400。' },
        intervalMaxMs: { type: 'number', description: 'add/remove 最大间隔毫秒数，默认 3800。' },
      },
      async execute(args) {
        const act = String(args.action || (args.collectionId ? 'items' : 'list')).trim().toLowerCase()
        if (act === 'add' || act === 'remove') {
          const data = await manageCollectionItems({
            collectionId: args.collectionId,
            action: act,
            items: args.items,
            intervalMinMs: args.intervalMinMs,
            intervalMaxMs: args.intervalMaxMs,
          })
          return { ok: true, ...data }
        }
        if (act === 'list') {
          const data = await fetchUserCollections({
            urlToken: args.urlToken,
            offset: args.offset,
            limit: args.limit,
            maxChars: args.maxChars,
          })
          return { ok: true, ...data }
        }
        if (act === 'items') {
          if (!String(args.collectionId || '').trim()) {
            throw new ZhihuError('BAD_INPUT', '读取收藏夹条目需要传入 collectionId（ID、链接或收藏夹名称）')
          }
          const data = await fetchUserCollections({
            urlToken: args.urlToken,
            collectionId: args.collectionId,
            offset: args.offset,
            limit: args.limit,
            maxChars: args.maxChars,
          })
          return { ok: true, ...data }
        }
        throw new ZhihuError('BAD_INPUT', `不支持的 action：${act}，可选 list / items / add / remove`)
      },
    })

    reg({
      name: 'zhihu_draft',
      description: '管理知乎回答或专栏文章草稿箱（绝不自动公开发布）。保存时自动将 Markdown 转为知乎富文本 HTML（专栏正文无需重复写一级标题 # Title），默认 mode="create_only" 开启防覆盖与防同名重复保护。',
      parameters: {
        kind: { type: 'string', required: true, enum: ['answer', 'article'], description: '草稿类型：answer（回答草稿）/ article（专栏文章草稿）。' },
        action: { type: 'string', enum: ['list', 'get', 'save', 'delete'], description: '操作：list（仅 article，默认）/ get（answer 默认）/ save / delete（删除前需向用户确认）。' },
        question: { type: 'string', description: '仅 kind="answer" 必填：知乎问题链接（/question/xxx）或纯问题 ID。' },
        articleId: { type: 'string', description: '仅 kind="article"：草稿 ID 或 /p/xxx/edit 链接（get/delete 必填；save 留空则新建）。' },
        title: { type: 'string', description: '仅 kind="article"：文章标题（新建必填，更新可选）。' },
        content: { type: 'string', description: 'action="save" 必填：Markdown 或 HTML 正文。' },
        format: { type: 'string', enum: ['auto', 'markdown', 'html'], description: '正文格式，默认 auto。' },
        mode: { type: 'string', enum: ['create_only', 'append', 'overwrite', 'new'], description: 'save 策略：create_only（默认防覆盖）/ append / overwrite / new（仅 article 同名另建）。' },
        limit: { type: 'number', description: '仅 kind="article", action="list" 返回条数（1-30），默认 20。' },
      },
      async execute(args) {
        const kind = String(args.kind || '').trim().toLowerCase()
        if (kind === 'answer') {
          const data = await manageAnswerDraft({
            question: args.question,
            action: args.action || 'get',
            content: args.content,
            format: args.format || 'auto',
            mode: args.mode || 'create_only',
          })
          return { ok: true, ...data }
        }
        if (kind === 'article') {
          const data = await manageArticleDraft({
            action: args.action || 'list',
            articleId: args.articleId,
            title: args.title,
            content: args.content,
            format: args.format || 'auto',
            mode: args.mode || 'create_only',
            limit: args.limit,
          })
          return { ok: true, ...data }
        }
        throw new ZhihuError('BAD_INPUT', `不支持的 kind：${args.kind || '(空)'}，可选 answer / article`)
      },
    })

    reg({
      name: 'zhihu_download_images',
      description: '按需下载知乎正文或评论配图（仅放行 *.zhimg.com）到本机临时缓存并返回 localPath，供 read_image 查看（缓存 24 小时自动清理）。',
      parameters: {
        urls: { type: 'array', items: { type: 'string' }, required: true, description: '知乎图片 URL 列表（来自各工具返回的 images[].url 或 originalUrl）。' },
        maxCount: { type: 'number', description: '可选，本次最多下载张数（1-15），默认遵循插件设置。' },
      },
      async execute(args) {
        const cfg = readSettings()
        const data = await downloadZhihuImages(args.urls, {
          maxCount: args.maxCount || cfg.maxImagesPerItem,
        })
        return { ok: true, ...data }
      },
    })
  })

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      disposeBrowserVerifySession().catch(() => {})
    }, 'dsh-zhihu-summary: cleanup browser verify session')
  }

  ctx.inject(['webServer'], (c) => {
    c.effect(() => registerWebConsole(c), 'dsh-zhihu-summary: /zhihu API 路由')
  })

  ctx.inject(['dshGo'], (c) => {
    const requireLoggedIn = () => {
      const { store, error } = readStoreSafe()
      if (error) return { err: { toast: error, open: 'panel:zhihu-account' } }
      const acc = getActiveAccount(store)
      if (!acc?.cookies?.z_c0) return { err: { toast: '请先登录知乎账号', open: 'panel:zhihu-account' } }
      return { acc }
    }
    c.dshGo.panel('zhihu-digest', {
      view: (_scope, caps) => {
        const en = String(caps.locale || '').startsWith('en')
        return {
          type: 'stack',
          title: en ? 'Zhihu Digest' : '知乎总结',
          children: [
            { type: 'callout', text: { $: 'data.statusText' }, tone: { $: 'data.statusTone' } },
            {
              type: 'actions',
              items: [
                { label: en ? 'Home Feed' : '主页推荐', icon: 'home', action: 'runHome' },
                { label: en ? 'Hot List' : '知乎热榜', icon: 'star', action: 'runHot' },
                { label: en ? 'Following' : '关注动态', icon: 'chats', action: 'runFollow' },
                { label: en ? 'Search' : '搜知乎', icon: 'search', action: 'runSearch' },
              ],
            },
            {
              type: 'actions',
              items: [
                { label: en ? 'Collections' : '我的收藏夹', icon: 'bookmark', action: 'runCollections' },
                { label: en ? 'Comments' : '读评论区', icon: 'forum', action: 'runComments' },
                { label: en ? 'Q Answers' : '问题回答', icon: 'list', action: 'runQuestion' },
                { label: en ? 'Member' : '查答主', icon: 'user', action: 'runMember' },
              ],
            },
            {
              type: 'actions',
              items: [
                { label: en ? 'Inbox' : '评论通知', icon: 'bell', action: 'runNotifications' },
                { label: en ? 'Draft Answer' : '代答草稿', icon: 'write', action: 'runAnswerDraft' },
                { label: en ? 'Eval Work' : '评收藏/盐选', icon: 'book', action: 'runEval' },
                { label: en ? 'Read Link' : '总结链接', icon: 'link', action: 'runUrl' },
              ],
            },
            {
              type: 'actions',
              items: [
                { label: en ? 'Draft Article' : '写文章草稿', icon: 'write', action: 'runArticleDraft' },
                { label: en ? 'Account' : '账号与设置', icon: 'settings', action: 'openAccount' },
                { label: en ? 'Verify Link' : '复制验证链接', icon: 'copy', action: 'copyRiskUrl' },
              ],
            },
            {
              type: 'text',
              tone: 'muted',
              text: en
                ? 'Copy a Zhihu link, keyword, or @user first; tapping a button inserts the prompt with clipboard filled.'
                : '可先复制链接/关键词/答主主页，再点上方按钮自动带入输入框（仅填入，不自动发送）。',
            },
          ],
        }
      },
      data: (_scope, emit) => {
        emit(accountSnapshot())
        return () => {}
      },
      actions: {
        runHome: () => {
          const { err } = requireLoggedIn()
          if (err) return err
          return { insert: '调用知乎工具刷一下首页，简单判断内容的价值，详细总结高价值高熵内容，可以把里边的金句或特别搞笑、离谱的事摘出来，其余的简单总结。' }
        },
        runHot: () => {
          const { err } = requireLoggedIn()
          if (err) return err
          const cfg = readSettings()
          return { insert: `帮我调用知乎工具总结当前知乎热榜前${cfg.hotQuestions}个问题（每题至少读${cfg.hotAnswersPerQuestion}个回答）。` }
        },
        runFollow: () => {
          const { err } = requireLoggedIn()
          if (err) return err
          return { insert: '帮我调用 zhihu_feed 工具（source: "follow"）读取我关注的知乎用户最新动态并总结重点。' }
        },
        runSearch: (scope) => {
          const { err } = requireLoggedIn()
          if (err) return err
          const clip = String(scope.clipboard || '').trim()
          if (clip && clip.length <= 60 && !clip.includes('\n') && !/^https?:\/\//i.test(clip)) {
            return { insert: `帮我调用 zhihu_search 工具搜索知乎并总结高赞结果：${clip}` }
          }
          return { insert: '帮我调用 zhihu_search 工具搜索知乎并总结高赞结果：', toast: '请在输入框后面填入搜索关键词' }
        },
        runCollections: () => {
          const { err } = requireLoggedIn()
          if (err) return err
          return { insert: '帮我调用 zhihu_collection 工具列出我的知乎收藏夹（如需读取或整理指定收藏夹，请在后面补充名称）。' }
        },
        runComments: (scope) => {
          const { err } = requireLoggedIn()
          if (err) return err
          const url = extractZhihuCandidate(scope.clipboard || '')
          if (url) {
            return { insert: `帮我调用 zhihu_discussion 工具（mode: "comments"）读取这个知乎链接的热评与楼中楼讨论：${url}` }
          }
          return { insert: '帮我调用 zhihu_discussion 工具（mode: "comments"）读取这个知乎链接的评论区：', toast: '请在输入框后面粘贴知乎链接' }
        },
        runQuestion: (scope) => {
          const { err } = requireLoggedIn()
          if (err) return err
          const url = extractZhihuCandidate(scope.clipboard || '')
          if (url) {
            return { insert: `帮我调用 zhihu_discussion 工具（mode: "answers"）读取这个问题下的更多高赞与最新回答：${url}` }
          }
          return { insert: '帮我调用 zhihu_discussion 工具（mode: "answers"）读取这个问题下的回答列表：', toast: '请在输入框后面粘贴知乎问题链接' }
        },
        runMember: (scope) => {
          const { err } = requireLoggedIn()
          if (err) return err
          const clip = String(scope.clipboard || '').trim()
          const url = extractZhihuCandidate(clip)
          if (url && /\/people\//i.test(url)) {
            return { insert: `帮我调用 zhihu_member 工具查看该知乎答主的主页简介、近期动态与代表作：${url}` }
          }
          if (clip && clip.length <= 40 && !clip.includes('\n') && !/^https?:\/\//i.test(clip)) {
            return { insert: `帮我调用 zhihu_member 工具查看该知乎答主的主页简介、近期动态与代表作：${clip}` }
          }
          return { insert: '帮我调用 zhihu_member 工具查看知乎答主主页（请补充主页链接或 urlToken）：', toast: '请在输入框后面粘贴答主主页链接或 urlToken' }
        },
        runNotifications: () => {
          const { err } = requireLoggedIn()
          if (err) return err
          return { insert: '帮我调用 zhihu_feed 工具（source: "notifications"）查看我最近的知乎评论与回复通知，并整理出需要回复的重点。' }
        },
        runAnswerDraft: (scope) => {
          const { err } = requireLoggedIn()
          if (err) return err
          const url = extractZhihuCandidate(scope.clipboard || '')
          if (url && /\/question\/\d+/i.test(url)) {
            return { insert: `帮我先阅读这个问题与高赞回答，再起草一篇高质量回答并用 zhihu_draft（kind: "answer"）保存到草稿箱（不要发布）：${url}` }
          }
          return {
            insert: '帮我先阅读这个问题与高赞回答，再起草一篇高质量回答并用 zhihu_draft（kind: "answer"）保存到草稿箱（不要发布）：',
            toast: '请在输入框后面粘贴知乎问题链接',
          }
        },
        runArticleDraft: (scope) => {
          const { err } = requireLoggedIn()
          if (err) return err
          const clip = String(scope.clipboard || '').trim()
          const url = extractZhihuCandidate(clip)
          if (url && /zhuanlan\.zhihu\.com\/p\/\d+/i.test(url)) {
            return { insert: `帮我用 zhihu_draft（kind: "article"）读取并完善这篇知乎专栏草稿（不要发布）：${url}` }
          }
          if (clip && clip.length <= 80 && !clip.includes('\n') && !/^https?:\/\//i.test(clip)) {
            return { insert: `帮我围绕这个主题写一篇知乎专栏文章，并用 zhihu_draft（kind: "article"）保存到草稿箱（不要发布）：${clip}` }
          }
          return {
            insert: '帮我写一篇知乎专栏文章并用 zhihu_draft（kind: "article"）保存到草稿箱（不要发布），主题/要求：',
            toast: '请在输入框后面填写文章主题或粘贴 /p/xxx/edit 草稿链接',
          }
        },
        runEval: (scope) => {
          const { err } = requireLoggedIn()
          if (err) return err
          const clip = String(scope.clipboard || '').trim()
          const url = extractZhihuCandidate(clip)
          if (url) {
            return { insert: `帮我调用 zhihu_read 工具（mode: "evaluate"）评估这个收藏夹或盐选作品值不值得读：${url}` }
          }
          if (clip && clip.length <= 60 && !clip.includes('\n')) {
            return { insert: `帮我调用 zhihu_read 工具（mode: "evaluate"）评估这部盐选小说值不值得读：${clip}` }
          }
          return {
            insert: '帮我调用 zhihu_read 工具（mode: "evaluate"）评估这个收藏夹或盐选小说值不值得读：',
            toast: '请在输入框后面粘贴链接或小说名',
          }
        },
        runUrl: (scope) => {
          const { err } = requireLoggedIn()
          if (err) return err
          const url = extractZhihuCandidate(scope.clipboard || '')
          if (url) {
            return { insert: `帮我调用 zhihu_read 工具读取并总结这个知乎链接：${url}` }
          }
          return {
            insert: '帮我调用 zhihu_read 工具读取并总结这个知乎链接：',
            toast: '请在输入框后面粘贴知乎链接',
          }
        },
        openAccount: () => ({ open: 'panel:zhihu-account' }),
        copyRiskUrl: () => copyRiskUrlEffect(),
      },
    })

    c.dshGo.panel('zhihu-account', {
      view: (_scope, caps) => {
        const en = String(caps.locale || '').startsWith('en')
        return {
          type: 'stack',
          title: en ? 'Zhihu Account & Settings' : '知乎账号与设置',
          children: [
            { type: 'callout', text: { $: 'data.statusText' }, tone: { $: 'data.statusTone' } },
            {
              type: 'keyValue',
              items: [
                [en ? 'Active Account' : '当前账号', { $: 'data.activeName' }],
                [en ? 'Saved Accounts' : '已存账号数', { $: 'data.accountCount' }],
                [en ? 'Limits' : '抓取配置', { $: 'data.limitsSummary' }],
                [en ? 'Verify URL' : '风控验证链接', { $: 'data.riskUrl' }],
              ],
            },
            {
              type: 'actions',
              items: [
                { label: en ? 'QR Login' : '扫码登录', icon: 'qr', action: 'startQr' },
                { label: en ? 'Check QR' : '查扫码结果', icon: 'refresh', action: 'pollQr' },
                { label: en ? 'Paste Cookie' : '导入剪贴板Cookie', icon: 'paste', action: 'importClipboard' },
                { label: en ? 'Copy Verify Link' : '复制验证链接', icon: 'copy', action: 'copyRiskUrl' },
              ],
            },
            { type: 'text', text: { $: 'data.qrHint' }, tone: 'muted' },
            { type: 'image', src: { $: 'data.qrImage' }, alt: en ? 'Zhihu QR' : '知乎扫码登录二维码', aspect: 1 },
            {
              type: 'list',
              items: { $: 'data.accountList' },
            },
            {
              type: 'actions',
              items: [
                { label: en ? 'Health Check' : '检测账号连通性', icon: 'check', action: 'checkHealth' },
                { label: en ? 'Clear Flag' : '清除风控/暂停标记', icon: 'refresh', action: 'unblock' },
                { label: en ? 'Remove Active' : '删除当前账号', icon: 'delete', action: 'removeActive' },
              ],
            },
          ],
        }
      },
      data: (_scope, emit) => {
        emit(accountSnapshot())
        return () => {}
      },
      actions: {
        startQr: () => ({
          pending: { label: '生成二维码', timeoutMs: 25_000 },
          result: async () => {
            try {
              const r = await startQrLogin({ useChromiumPrewarm: false })
              return { toast: r.status === 'waiting' ? '请扫二维码' : r.message, patch: accountSnapshot({ qrHint: r.message, qrImage: r.qrDataUrl || null }) }
            } catch (err) {
              const msg = err?.message || '生成二维码失败'
              return { toast: msg, patch: accountSnapshot({ qrHint: msg, qrImage: null }) }
            }
          },
        }),
        pollQr: () => ({
          pending: { label: '查询扫码', timeoutMs: 15_000 },
          result: async () => {
            try {
              const r = await pollQrLogin()
              const snap = accountSnapshot({ qrHint: r.message, qrImage: r.qrDataUrl || null })
              return { toast: r.status === 'succeeded' ? '登录成功' : (r.status === 'risk_control' ? '触发安全验证，请复制验证链接在浏览器打开或粘贴 Cookie' : r.message), patch: snap }
            } catch (err) {
              const msg = err?.message || '查询扫码状态失败'
              return { toast: msg, patch: accountSnapshot({ qrHint: msg }) }
            }
          },
        }),
        importClipboard: (scope) => {
          const clip = String(scope.clipboard || '').trim()
          if (!clip) return { toast: '剪贴板里没有 Cookie 内容' }
          return {
            pending: { label: '验证Cookie', timeoutMs: 15_000 },
            result: async () => {
              try {
                const acc = await verifyAndSaveCookieString(clip)
                return { toast: `已登录：${acc.name}`, patch: accountSnapshot({ qrHint: `已通过 Cookie 导入账号「${acc.name}」` }) }
              } catch (err) {
                return { toast: err?.message || 'Cookie 验证失败' }
              }
            },
          }
        },
        switchAccount: (_scope, event) => {
          const id = event?.value?.id || event?.value
          if (!id) return { toast: '未指定账号' }
          try {
            const acc = switchAccount(String(id))
            return { toast: `已切换：${acc.name}`, patch: accountSnapshot() }
          } catch (err) {
            return { toast: err?.message || '切换失败' }
          }
        },
        checkHealth: () => ({
          pending: { label: '检测连通性', timeoutMs: 15_000 },
          result: async () => {
            try {
              const acc = await checkActiveAccountHealth()
              return { toast: `账号正常：${acc.name}`, patch: accountSnapshot() }
            } catch (err) {
              return { toast: err?.message || '账号异常', patch: accountSnapshot() }
            }
          },
        }),
        unblock: () => {
          try {
            const active = getActiveAccount()
            if (!active) return { toast: '没有可恢复的账号' }
            setAccountBlocked(active.id, null)
            return { toast: '已清除风控/暂停标记', patch: accountSnapshot() }
          } catch (err) {
            return { toast: err?.message || '操作失败', patch: accountSnapshot() }
          }
        },
        removeActive: () => {
          try {
            const active = getActiveAccount()
            if (!active) return { toast: '没有可删除的账号' }
            removeAccount(active.id)
            return { toast: `已删除：${active.name}`, patch: accountSnapshot() }
          } catch (err) {
            return { toast: err?.message || '操作失败', patch: accountSnapshot() }
          }
        },
        copyRiskUrl: () => copyRiskUrlEffect(),
      },
    })
  })
}
