import { loadHostDeps } from './hostdeps.mjs'
import {
  ZhihuError,
  checkActiveAccountHealth,
  createCollection,
  deleteCollection,
  disposeBrowserVerifySession,
  downloadZhihuImages,
  evaluateTarget,
  fetchCollectionMembership,
  fetchComments,
  fetchFollowMoments,
  fetchHomeFeed,
  fetchHotList,
  fetchHotSearch,
  fetchMemberProfile,
  fetchNotifications,
  fetchQuestionAnswers,
  fetchReadHistory,
  fetchRecentFollowees,
  fetchUserCollections,
  getLatestQrAttempt,
  getRiskVerificationUrl,
  manageAnswerDraft,
  manageArticleDraft,
  manageCollectionItems,
  pollQrLogin,
  readSaltCatalog,
  readZhihuBatch,
  readZhihuUrl,
  searchZhihu,
  startQrLogin,
  updateCollection,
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
import { formatToolOutput } from './format.js'
import { registerWebConsole } from './web-console.js'

export const name = 'dsh-zhihu-summary'

const { defineTool } = await loadHostDeps()

const safeJson = (v) => {
  if (v === undefined || v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v
  try { return JSON.parse(JSON.stringify(v)) } catch { return String(v) }
}

const makeToolOutput = (toolName) => ({
  schema: { type: 'object', properties: {}, additionalProperties: true },
  render: (args, value) => [{
    type: 'text',
    text: formatToolOutput(toolName, args, value),
  }],
})

function formatToolError(err) {
  if (err instanceof ZhihuError) {
    const riskUrl = err.code === 'RISK_CONTROL' ? (err.detail?.redirect || getRiskVerificationUrl()) : undefined
    const needsAccountHint = ['NO_ACCOUNT', 'LOGIN_REQUIRED', 'NO_URL_TOKEN', 'BAD_COOKIE', 'RATE_LIMITED'].includes(err.code)
    return {
      ok: false,
      errorCode: err.code,
      message: err.message,
      ...(riskUrl ? { riskUrl } : {}),
      ...(err.code === 'RISK_CONTROL'
        ? { hint: `触发知乎风控：请打开验证链接 ${riskUrl}，或在网页端「设置 → 知乎总结」/ 手机端「知乎账号与设置」面板处理后重试。` }
        : (needsAccountHint ? { hint: '请在网页端「设置 → 知乎总结」或手机端「知乎账号与设置」面板登录或切换知乎账号。' } : {})),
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
    qrHint: qr?.message || '点击「扫码登录」生成二维码（如需粘贴 Cookie 导入请在网页端「设置 → 知乎总结」操作）。',
    ...extra,
  }
}

function shortToast(msg, fallback = '操作完成') {
  const s = String(msg || fallback).replace(/\s+/g, ' ').trim() || fallback
  const chars = [...s]
  return chars.length > 40 ? `${chars.slice(0, 39).join('')}…` : s
}

function copyRiskUrlEffect() {
  return { copy: getRiskVerificationUrl(), toast: '已复制知乎验证链接，请用浏览器打开' }
}

export async function apply(ctx) {
  ctx.inject(['tools'], (c) => {
    const reg = (spec) => c.tools.register(defineTool({
      ...spec,
      output: spec.output || makeToolOutput(spec.name),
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
      description: '读取知乎信息流、浏览历史、热搜词或通知收件箱（自动过滤广告与付费内容）：source="home"（主页推荐）/ "hot"（热榜及高赞回答）/ "follow"（关注动态）/ "notifications"（通知收件箱，默认跨页过滤评论与回复）/ "history"（云端浏览历史）/ "hot_search"（热搜词）/ "recent_followees"（最近有动态的关注用户）。',
      parameters: {
        source: { type: 'string', required: true, enum: ['home', 'hot', 'follow', 'notifications', 'history', 'hot_search', 'recent_followees'], description: '信息流类型：home / hot / follow / notifications / history / hot_search / recent_followees。' },
        limit: { type: 'number', description: 'home/follow/notifications/history 返回条数（1-20），hot_search 支持 1-30，省略遵循设置或默认值。' },
        cursor: { type: 'string', description: 'follow 翻页游标（nextCursor）。' },
        offset: { type: 'string', description: 'notifications 翻页游标或 history 数字偏移量（nextOffset）。' },
        topQuestions: { type: 'number', description: 'hot 热榜题数（1-10），省略遵循设置。' },
        answersPerQuestion: { type: 'number', description: 'hot 每题回答数（1-5），省略遵循设置。' },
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
        if (src === 'history') {
          const data = await fetchReadHistory({
            limit: args.limit,
            offset: Number(args.offset) || 0,
          })
          return { ok: true, ...data }
        }
        if (src === 'hot_search') {
          const data = await fetchHotSearch({
            limit: args.limit,
          })
          return { ok: true, ...data }
        }
        if (src === 'recent_followees') {
          const data = await fetchRecentFollowees()
          return { ok: true, ...data }
        }
        throw new ZhihuError('BAD_INPUT', `不支持的 source：${args.source || '(空)'}，可选 home / hot / follow / notifications / history / hot_search / recent_followees`)
      },
    })

    reg({
      name: 'zhihu_search',
      description: '按关键词搜索知乎回答、文章、问题、用户或盐言故事（签名 v4 search_v3；结果均带 authorUrlToken/urlToken 或 paid_column 章节链接；查特定答主历史内容请用 zhihu_member 的 keyword 参数）。',
      parameters: {
        query: { type: 'string', required: true, description: '搜索关键词、知乎用户昵称或盐言故事名/作者名。' },
        type: { type: 'string', enum: ['general', 'people', 'salt'], description: '搜索类型：general（默认，综合搜索回答/文章/问题及匹配用户）/ people（专门按昵称搜索知乎用户）/ salt（盐言故事垂搜，返回 paid_column/section 链接与开头摘要）。' },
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
      description: '读取知乎单个链接的正文、配图索引（[图N] 及宽高）与高赞评论，或传 urls 批量串行预览（上限 6 条、同题去重），也支持评估收藏夹/专栏/盐言作品或分页读取盐言全目录（mode="catalog"，不绕付费墙）。长文返回 truncated=true 时可传 offset=nextOffset 分段续读。',
      parameters: {
        target: { type: 'string', description: '知乎回答/文章/问题/想法/收藏夹/专栏/盐选链接或短链，或盐选作品名关键词/skuId（注：soia.zhihu.com 空壳分享链不含故事 ID，请改传故事名）。与 urls 二选一。' },
        urls: { type: 'array', items: { type: 'string' }, description: '可选：批量串行读取知乎链接数组（上限 6 条，默认 compact=true、每条 maxChars=3000，同题自动去重）。' },
        mode: { type: 'string', enum: ['url', 'evaluate', 'catalog'], description: '模式：url（默认，读链接正文；收藏夹/专栏/盐选链接会自动评估）/ evaluate（评估收藏夹、专栏或盐选作品）/ catalog（分页读取盐言作品章节目录）。' },
        offset: { type: 'number', description: 'mode="url" 字符偏移量，或 mode="catalog" 章节偏移量，默认 0。' },
        limit: { type: 'number', description: '仅 mode="catalog" 每页章节数（1-50），默认 20。' },
        maxChars: { type: 'number', description: '单次最大返回字数（url 默认遵循设置 60000，evaluate 试读默认遵循设置 15000，批量 urls 默认 3000）。' },
        withImages: { type: 'string', enum: ['off', 'index', 'auto'], description: '仅 mode="url" 或 urls 临时覆盖读图模式：index（保留[图N]与图片清单）/ auto（自动下载前N张）/ off（纯文字）。' },
        compact: { type: 'boolean', description: '精简模式：省略重复题面详情（questionDetail）、跳过热评请求并省略固定提示文案（单链接默认 false，urls 批量默认 true）。' },
      },
      async execute(args) {
        const cfg = readSettings()
        if (Array.isArray(args.urls) && args.urls.length > 0) {
          const data = await readZhihuBatch(args.urls, {
            maxChars: args.maxChars,
            withImages: args.withImages,
            compact: args.compact !== undefined ? Boolean(args.compact) : true,
          })
          return { ok: true, ...data }
        }
        const raw = String(args.target || args.url || '').trim()
        if (!raw) {
          throw new ZhihuError('BAD_INPUT', '请传入 target（单个链接/作品名）或 urls（链接数组）')
        }
        if (String(args.mode || '').trim().toLowerCase() === 'catalog') {
          const data = await readSaltCatalog(raw, {
            offset: args.offset,
            limit: args.limit,
          })
          return { ok: true, ...data }
        }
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
          compact: Boolean(args.compact),
        })
        return { ok: true, ...data }
      },
    })

    reg({
      name: 'zhihu_discussion',
      description: '分页读取问题下的回答列表（mode="answers"），或读取回答/文章/想法/问题/盐言故事章节的评论区及楼中楼回复（mode="comments"，每页 9 条主评；传入主评 ID 且 type="comment" 时读取主评全文并每页 20 条展开楼中楼）。',
      parameters: {
        target: { type: 'string', required: true, description: '知乎链接或纯数字 ID（含 /market/paid_column/.../section/xxx）；展开楼中楼时传主评论 ID（配合 mode="comments", type="comment"）。' },
        mode: { type: 'string', required: true, enum: ['answers', 'comments'], description: 'answers（问题下回答列表）/ comments（评论区与楼中楼）。' },
        type: { type: 'string', enum: ['answer', 'article', 'pin', 'question', 'comment', 'salt_section'], description: '仅 mode="comments" 且 target 为纯 ID 时指定类型，默认 answer；展开楼中楼传 comment；盐言章节 ID 传 salt_section。' },
        order: { type: 'string', description: '排序：answers 支持 default（热度）/ updated（最新）；comments 支持 normal（热评）/ ts（最新，楼中楼默认）。' },
        cursor: { type: 'string', description: 'answers 翻页游标（nextCursor）。' },
        offset: { type: 'string', description: 'comments 翻页游标（nextOffset）。' },
        limit: { type: 'number', description: '仅 mode="answers" 每页条数（1-20），默认 10。' },
        maxChars: { type: 'number', description: '仅 mode="answers" 单条回答字数上限，默认遵循热榜设置。' },
        includePaid: { type: 'boolean', description: '仅 mode="answers" 是否包含盐选付费回答，默认 false。' },
        onlyAuthor: { type: 'boolean', description: '仅 mode="comments"（非楼中楼）：只看原作者发言的主评或含作者预览回复的楼（防风控限页扫描）。' },
        keyword: { type: 'string', description: '仅 mode="comments"（非楼中楼）：按关键词筛选主评及服务端预览子评（防风控限页扫描）。' },
        maxPages: { type: 'number', description: '仅 mode="comments" 启用 onlyAuthor/keyword 时最多扫描页数（1-5，默认 3）。' },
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
            onlyAuthor: Boolean(args.onlyAuthor),
            keyword: args.keyword,
            maxPages: args.maxPages,
          })
          return { ok: true, ...data }
        }
        throw new ZhihuError('BAD_INPUT', `不支持的 mode：${args.mode || '(空)'}，可选 answers / comments`)
      },
    })

    reg({
      name: 'zhihu_member',
      description: '读取指定知乎用户的主页简介、关注/拉黑状态、获赞统计、近期动态与代表作（默认），支持 keyword 在该用户历史内容中站内检索，或通过 listType 单独分页读取其想法、专栏投稿（含他人专栏）、关注/粉丝、关注的专栏/问题/收藏夹、收录文章或本人已发文章。支持 urlToken、主页链接或昵称。',
      parameters: {
        target: { type: 'string', required: true, description: '知乎用户 urlToken（如回答返回的 authorUrlToken）、主页链接（/people/xxx）或用户昵称。' },
        listType: { type: 'string', enum: ['pins', 'followees', 'followers', 'following_columns', 'following_questions', 'following_favlists', 'included_articles', 'column_contributions', 'published_articles'], description: '可选：按分类分页拉取单项列表（column_contributions 支持查看他人专栏；published_articles 仅支持本人账号；省略时返回主页概览+动态+代表作）。' },
        keyword: { type: 'string', description: '可选：在该用户历史内容（回答/文章/想法/问题）中执行知乎原生站内检索（单页最多 20 条，可配合 offset 翻页）。' },
        sortBy: { type: 'string', enum: ['voteups', 'created'], description: '回答排序（默认概览模式）：voteups（按赞同数，默认）/ created（最新发布）。' },
        limit: { type: 'number', description: '抓取条数（1-20），默认 10。' },
        offset: { type: 'number', description: '分页偏移量，默认 0。' },
        cursor: { type: 'string', description: '仅默认概览模式：继续翻页近期动态（传入上次返回的 activitiesNextCursor）。' },
        maxChars: { type: 'number', description: '单条内容最大字数，默认 4000。' },
      },
      async execute(args) {
        const data = await fetchMemberProfile(String(args.target || ''), {
          listType: args.listType,
          keyword: args.keyword,
          sortBy: args.sortBy,
          limit: args.limit,
          offset: args.offset,
          cursor: args.cursor,
          maxChars: args.maxChars,
        })
        return { ok: true, ...data }
      },
    })

    reg({
      name: 'zhihu_collection',
      description: '列出、读取、新建、编辑或删除知乎收藏夹，查询关注的收藏夹或条目所属收藏夹，或向指定收藏夹批量添加/取消收藏（内置 2.4–3.8 秒防风控间隔；修改条目或删除整夹前必须先向用户确认目标名称/ID与条目数，删除整夹不可恢复）。',
      parameters: {
        action: { type: 'string', enum: ['list', 'items', 'add', 'remove', 'create', 'update', 'delete', 'following', 'contains'], description: '操作：list（默认，列收藏夹，支持分页）/ items（读条目）/ add / remove / create（新建）/ update（编辑名称/简介/公开性）/ delete（删除整夹，不可恢复）/ following（列关注的收藏夹）/ contains（查单条回答/文章在哪些收藏夹）。' },
        collectionId: { type: 'string', description: '收藏夹 ID、链接或名称（如 "待看"）；items/add/remove/update/delete 必填（update/delete 按名称时仅允许精确匹配）。' },
        title: { type: 'string', description: 'create 必填、update 可选：收藏夹名称。' },
        description: { type: 'string', description: 'create/update 可选：收藏夹简介。' },
        isPublic: { type: 'boolean', description: 'create/update 可选：是否公开（create 默认 false 私密；update 省略保留原值）。' },
        urlToken: { type: 'string', description: '可选，其他知乎用户的 urlToken（仅 list/items/following）。' },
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
          description: 'add/remove 必填（支持批量）；contains 时传单条 [{ "id": "...", "type": "answer" }]。',
        },
        offset: { type: 'number', description: '分页偏移量（list/items/following），默认 0。' },
        limit: { type: 'number', description: '每页条数（list 默认 50 最大 50；items/following 默认 20 最大 20）。' },
        maxChars: { type: 'number', description: '单条正文最大字数（items），默认 4000。' },
        intervalMinMs: { type: 'number', description: 'add/remove 最小间隔毫秒数，默认 2400。' },
        intervalMaxMs: { type: 'number', description: 'add/remove 最大间隔毫秒数，默认 3800。' },
      },
      async execute(args) {
        const act = String(args.action || (args.collectionId ? 'items' : 'list')).trim().toLowerCase()
        if (act === 'create') {
          const data = await createCollection({
            title: args.title,
            description: args.description,
            isPublic: args.isPublic,
          })
          return { ok: true, ...data }
        }
        if (act === 'update') {
          const data = await updateCollection({
            collectionId: args.collectionId,
            title: args.title,
            description: args.description,
            isPublic: args.isPublic,
          })
          return { ok: true, ...data }
        }
        if (act === 'delete') {
          const data = await deleteCollection({
            collectionId: args.collectionId,
          })
          return { ok: true, ...data }
        }
        if (act === 'following') {
          const acc = getActiveAccount()
          const targetToken = String(args.urlToken || acc?.urlToken || '').trim()
          if (!targetToken) throw new ZhihuError('NO_URL_TOKEN', '当前账号缺少 urlToken，请先运行连通性检测或传入 urlToken')
          const data = await fetchMemberProfile(targetToken, {
            listType: 'following_favlists',
            limit: args.limit,
            offset: args.offset,
          })
          return { ok: true, mode: 'following_collections', ...data }
        }
        if (act === 'contains') {
          const first = Array.isArray(args.items) && args.items[0] ? args.items[0] : null
          const targetRef = first ? String(first.url || first.id || '') : String(args.collectionId || '')
          const data = await fetchCollectionMembership({
            target: targetRef,
            type: first?.type || '',
          })
          return { ok: true, ...data }
        }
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
        throw new ZhihuError('BAD_INPUT', `不支持的 action：${act}，可选 list / items / add / remove / create / update / delete / following / contains`)
      },
    })

    reg({
      name: 'zhihu_draft',
      description: '管理知乎回答或专栏文章草稿箱，或查看本人已发布专栏文章及互动数据（绝不自动公开发布）。保存时自动将 Markdown 转为知乎富文本 HTML（专栏正文无需重复写一级标题 # Title），默认 mode="create_only" 开启防覆盖与防同名重复保护。',
      parameters: {
        kind: { type: 'string', required: true, enum: ['answer', 'article'], description: '草稿类型：answer（回答草稿）/ article（专栏文章草稿及已发文章列表）。' },
        action: { type: 'string', enum: ['list', 'get', 'save', 'delete'], description: '操作：list（answer 和 article 均支持，默认）/ get / save / delete（删除前需向用户确认）。' },
        status: { type: 'string', enum: ['draft', 'published'], description: '仅 kind="article", action="list"：draft（默认草稿）/ published（本人已发布专栏文章及阅读赞藏评数据）。' },
        question: { type: 'string', description: '仅 kind="answer" 的 get/save/delete 必填：知乎问题链接（/question/xxx）或纯问题 ID。' },
        articleId: { type: 'string', description: '仅 kind="article"：草稿 ID 或 /p/xxx/edit 链接（get/delete 必填；save 留空则新建）。' },
        title: { type: 'string', description: '仅 kind="article"：文章标题（新建必填，更新可选）。' },
        content: { type: 'string', description: 'action="save" 必填：Markdown 或 HTML 正文。' },
        format: { type: 'string', enum: ['auto', 'markdown', 'html'], description: '正文格式，默认 auto。' },
        mode: { type: 'string', enum: ['create_only', 'append', 'overwrite', 'new'], description: 'save 策略：create_only（默认防覆盖）/ append / overwrite / new（仅 article 同名另建）。' },
        limit: { type: 'number', description: 'action="list" 返回条数（1-20），默认 20。' },
        offset: { type: 'number', description: 'action="list" 分页偏移量，默认 0。' },
      },
      async execute(args) {
        const kind = String(args.kind || '').trim().toLowerCase()
        if (kind === 'answer') {
          const data = await manageAnswerDraft({
            question: args.question,
            action: args.action || (args.question ? 'get' : 'list'),
            content: args.content,
            format: args.format || 'auto',
            mode: args.mode || 'create_only',
            limit: args.limit,
            offset: args.offset,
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
            offset: args.offset,
            status: args.status || 'draft',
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
                ? 'Tap a button above to insert the prompt template into the composer (does not auto-send; append link or keyword if needed).'
                : '点上方按钮可将提示词模板填入输入框（仅填入，不自动发送；需要链接或关键词的模板请在末尾补充）。',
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
        runSearch: () => {
          const { err } = requireLoggedIn()
          if (err) return err
          return { insert: '帮我调用 zhihu_search 工具搜索知乎并总结高赞结果：', toast: '请在输入框后面填入搜索关键词' }
        },
        runCollections: () => {
          const { err } = requireLoggedIn()
          if (err) return err
          return { insert: '帮我调用 zhihu_collection 工具列出我的知乎收藏夹（如需读取或整理指定收藏夹，请在后面补充名称）。' }
        },
        runComments: () => {
          const { err } = requireLoggedIn()
          if (err) return err
          return { insert: '帮我调用 zhihu_discussion 工具（mode: "comments"）读取这个知乎链接的评论区：', toast: '请在输入框后面粘贴知乎链接' }
        },
        runQuestion: () => {
          const { err } = requireLoggedIn()
          if (err) return err
          return { insert: '帮我调用 zhihu_discussion 工具（mode: "answers"）读取这个问题下的回答列表：', toast: '请在输入框后面粘贴知乎问题链接' }
        },
        runMember: () => {
          const { err } = requireLoggedIn()
          if (err) return err
          return { insert: '帮我调用 zhihu_member 工具查看知乎答主主页（请补充主页链接、urlToken 或昵称）：', toast: '请在输入框后面填写答主昵称或链接' }
        },
        runNotifications: () => {
          const { err } = requireLoggedIn()
          if (err) return err
          return { insert: '帮我调用 zhihu_feed 工具（source: "notifications"）查看我最近的知乎评论与回复通知，并整理出需要回复的重点。' }
        },
        runAnswerDraft: () => {
          const { err } = requireLoggedIn()
          if (err) return err
          return {
            insert: '帮我先阅读这个问题与高赞回答，再起草一篇高质量回答并用 zhihu_draft（kind: "answer"）保存到草稿箱（不要发布）：',
            toast: '请在输入框后面粘贴知乎问题链接',
          }
        },
        runArticleDraft: () => {
          const { err } = requireLoggedIn()
          if (err) return err
          return {
            insert: '帮我写一篇知乎专栏文章并用 zhihu_draft（kind: "article"）保存到草稿箱（不要发布），主题/要求：',
            toast: '请在输入框后面填写文章主题或粘贴 /p/xxx/edit 草稿链接',
          }
        },
        runEval: () => {
          const { err } = requireLoggedIn()
          if (err) return err
          return {
            insert: '帮我调用 zhihu_read 工具（mode: "evaluate"）评估这个收藏夹或盐选小说值不值得读：',
            toast: '请在输入框后面粘贴链接或小说名',
          }
        },
        runUrl: () => {
          const { err } = requireLoggedIn()
          if (err) return err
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
              return { toast: shortToast(r.status === 'waiting' ? '请扫二维码' : r.message), patch: accountSnapshot({ qrHint: r.message, qrImage: r.qrDataUrl || null }) }
            } catch (err) {
              const msg = err?.message || '生成二维码失败'
              return { toast: shortToast(msg), patch: accountSnapshot({ qrHint: msg, qrImage: null }) }
            }
          },
        }),
        pollQr: () => ({
          pending: { label: '查询扫码', timeoutMs: 15_000 },
          result: async () => {
            try {
              const r = await pollQrLogin()
              const snap = accountSnapshot({ qrHint: r.message, qrImage: r.qrDataUrl || null })
              return { toast: shortToast(r.status === 'succeeded' ? '登录成功' : (r.status === 'risk_control' ? '触发安全验证，请复制验证链接打开' : r.message)), patch: snap }
            } catch (err) {
              const msg = err?.message || '查询扫码状态失败'
              return { toast: shortToast(msg), patch: accountSnapshot({ qrHint: msg }) }
            }
          },
        }),
        switchAccount: (_scope, event) => {
          const id = event?.value?.id || event?.value
          if (!id) return { toast: '未指定账号' }
          try {
            const acc = switchAccount(String(id))
            return { toast: shortToast(`已切换：${acc.name}`), patch: accountSnapshot() }
          } catch (err) {
            return { toast: shortToast(err?.message || '切换失败') }
          }
        },
        checkHealth: () => ({
          pending: { label: '检测连通性', timeoutMs: 15_000 },
          result: async () => {
            try {
              const acc = await checkActiveAccountHealth()
              return { toast: shortToast(`账号正常：${acc.name}`), patch: accountSnapshot() }
            } catch (err) {
              return { toast: shortToast(err?.message || '账号异常'), patch: accountSnapshot() }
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
            return { toast: shortToast(err?.message || '操作失败'), patch: accountSnapshot() }
          }
        },
        removeActive: () => {
          try {
            const active = getActiveAccount()
            if (!active) return { toast: '没有可删除的账号' }
            removeAccount(active.id)
            return { toast: shortToast(`已删除：${active.name}`), patch: accountSnapshot() }
          } catch (err) {
            return { toast: shortToast(err?.message || '操作失败'), patch: accountSnapshot() }
          }
        },
        copyRiskUrl: () => copyRiskUrlEffect(),
      },
    })
  })
}
