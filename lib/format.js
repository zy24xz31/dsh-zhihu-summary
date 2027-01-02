function fmtTime(iso) {
  const s = String(iso || '').trim()
  if (!s) return ''
  const ms = Date.parse(s)
  if (!Number.isFinite(ms)) return s
  const d = new Date(ms + 8 * 3600 * 1000)
  return d.toISOString().slice(0, 16).replace('T', ' ')
}

function fmtAuthor(name, token) {
  const n = String(name || '').trim()
  const t = String(token || '').trim()
  if (n && t) return `${n}(@${t})`
  if (n) return n
  if (t) return `@${t}`
  return '匿名用户'
}

function meta(parts) {
  return parts.filter((x) => x !== undefined && x !== null && String(x).trim() !== '').join(' | ')
}

function indentLines(text, prefix = '  ') {
  const s = String(text ?? '')
  if (!s) return ''
  return s.split('\n').join(`\n${prefix}`)
}

function fmtImgDim(img) {
  if (!img || !img.width || !img.height) return ''
  return ` ${img.width}×${img.height}${Math.max(img.width, img.height) <= 200 ? ' 小图' : ''}`
}

function pushImages(lines, obj, indent = '') {
  if (!obj || typeof obj !== 'object') return
  const dl = Array.isArray(obj.downloadedImages) ? obj.downloadedImages : []
  const imgs = Array.isArray(obj.images) ? obj.images : []
  if (dl.length) {
    lines.push(`${indent}已下载配图(${dl.length}/${obj.imageCount || imgs.length || dl.length}):`)
    const dlIdx = new Set()
    for (const d of dl) {
      dlIdx.add(d.index)
      lines.push(`${indent}[图${d.index}] ${d.localPath || d.url}`)
    }
    const rest = imgs.filter((img) => !dlIdx.has(img.index))
    if (rest.length) {
      lines.push(`${indent}未下载配图:`)
      for (const img of rest) {
        lines.push(`${indent}[图${img.index}${fmtImgDim(img)}${img.caption ? `: ${img.caption}` : ''}] ${img.url}`)
      }
    }
    lines.push(`${indent}(可直接用 read_image 查看 localPath${rest.length ? '；其余可用 zhihu_download_images 拉取' : ''})`)
    return
  }
  if (!imgs.length) return
  const total = obj.imageCount || imgs.length
  lines.push(`${indent}配图(${total}${obj.imagesTruncated ? '+' : ''}):`)
  for (const img of imgs) {
    lines.push(`${indent}[图${img.index}${fmtImgDim(img)}${img.caption ? `: ${img.caption}` : ''}] ${img.url}`)
  }
  if (obj.imageHint) lines.push(`${indent}(${obj.imageHint})`)
}

function pushTopComments(lines, comments, indent = '') {
  if (!Array.isArray(comments) || !comments.length) return
  lines.push(`${indent}热评(${comments.length}):`)
  for (const c of comments) {
    const head = meta([
      `#${c.id}`,
      fmtAuthor(c.author, c.authorUrlToken),
      c.ipInfo,
      c.likeCount ? `👍${c.likeCount}` : '',
      c.replyCount ? `💬${c.replyCount}${c.hasMoreReplies ? '+' : ''}` : '',
      fmtTime(c.createdTime),
    ])
    lines.push(`${indent}- ${head}: ${c.content || ''}`)
    pushImages(lines, c, `${indent}  `)
  }
}

function fmtPaging(v) {
  const parts = []
  if (v.count !== undefined) parts.push(`count=${v.count}`)
  const total = v.totals !== undefined ? v.totals : v.totalCount
  if (total !== undefined) parts.push(`total=${total}`)
  if (v.offset !== undefined && v.offset !== '') parts.push(`offset=${v.offset}`)
  if (v.isEnd === true) parts.push('已到底')
  else if (v.nextOffset !== undefined && v.nextOffset !== null && v.nextOffset !== '') parts.push(`nextOffset=${v.nextOffset}`)
  else if (v.nextCursor) parts.push(`nextCursor=${v.nextCursor}`)
  return parts.join(' ')
}

function formatError(v) {
  const lines = [`[ERROR:${v.errorCode || 'UNKNOWN'}] ${v.message || '未知错误'}`]
  if (v.riskUrl) lines.push(`验证链接: ${v.riskUrl}`)
  if (v.hint) lines.push(`提示: ${v.hint}`)
  return lines.join('\n')
}

function formatAccount(v) {
  const s = v.settings || {}
  const accounts = Array.isArray(v.accounts) ? v.accounts : []
  const lines = [`[账号] ${v.statusText} | loggedIn=${Boolean(v.loggedIn)}`]
  if (v.storeError) lines.push(`存储异常: ${v.storeError}`)
  lines.push(
    `设置: home=${s.homeLimit}(${s.homeMaxChars}字) | hot=${s.hotQuestions}×${s.hotAnswersPerQuestion}(${s.hotMaxChars}字) | salt=${s.yanxuanTrialMaxChars}字 | url=${s.readUrlMaxChars}字 | img=${s.imageReadMode}(max=${s.maxImagesPerItem})`
  )
  lines.push(`已存账号(${accounts.length}):`)
  for (const a of accounts) {
    lines.push(
      `- ${meta([
        fmtAuthor(a.name, a.urlToken),
        `id=${a.id}`,
        a.active ? '[当前]' : '',
        a.isVip ? '[盐选VIP]' : '',
        a.blocked ? `[异常:${a.blocked.code}]` : '',
      ])}`
    )
  }
  return lines.join('\n')
}

function formatFeed(args, v) {
  if (Array.isArray(v.entries)) {
    const lines = [`[通知概览] account=${v.account} count=${v.count}`]
    for (const e of v.entries) {
      lines.push(`- ${meta([`[${e.subtype}] ${e.title}`, `未读=${e.unreadCount}`, e.isRead ? '已读' : '未读', fmtTime(e.createdTime)])}`)
      if (e.latestText) lines.push(`  ${indentLines(e.latestText, '  ')}`)
    }
    return lines.join('\n')
  }

  if (v.category) {
    const lines = [
      `[通知:${v.category}] account=${v.account} ${fmtPaging(v)}${v.pagesScanned ? ` scanned=${v.pagesScanned}` : ''}`,
    ]
    for (const it of v.items || []) {
      const readTag = it.isRead ? '已读' : '未读'
      if (it.category === 'comment') {
        lines.push(
          `- [${readTag}] ${meta([
            `notif#${it.id}`,
            it.commentId ? `cmt#${it.commentId}` : '',
            fmtAuthor(it.author, it.authorUrlToken),
            it.verb,
            fmtTime(it.createdTime),
            it.mergeCount > 1 ? `x${it.mergeCount}` : '',
            it.allowReply ? '可回复' : '',
          ])}`
        )
        if (it.commentContent) lines.push(`  评论: ${indentLines(it.commentContent, '  ')}`)
        lines.push(
          `  来源[${it.resourceType}:${it.parentId}]: ${meta([
            it.parentTitle,
            it.parentAuthor ? `作者:${it.parentAuthor}` : '',
            it.parentUrl,
          ])}`
        )
        if (it.parentExcerpt) lines.push(`  摘要: ${indentLines(it.parentExcerpt, '  ')}`)
      } else if (it.category === 'invite') {
        const actors = (it.actors || []).map((a) => fmtAuthor(a.name, a.urlToken)).join('、')
        lines.push(`- [${readTag}] ${meta([`notif#${it.id}`, '邀请回答', actors, it.verb, fmtTime(it.createdTime)])}`)
        lines.push(`  问题#${it.questionId}: ${meta([it.title, it.url])}`)
      } else if (v.category === 'follows') {
        lines.push(`- [${readTag}] ${meta([`notif#${it.id}`, it.title, fmtTime(it.createdTime), it.targetLink])}`)
        if (it.text) lines.push(`  ${indentLines(it.text, '  ')}`)
      } else {
        const actors = (it.actors || []).map((a) => fmtAuthor(a.name, a.urlToken)).join('、')
        lines.push(`- [${readTag}] ${meta([`notif#${it.id}`, actors, it.verb, fmtTime(it.createdTime)])}`)
        lines.push(`  ${meta([it.title, it.url])}`)
        if (it.excerpt) lines.push(`  ${indentLines(it.excerpt, '  ')}`)
      }
    }
    return lines.join('\n')
  }

  if (v.source === 'history') {
    const lines = [`[浏览历史] account=${v.account} ${fmtPaging(v)}`]
    for (const it of v.items || []) {
      lines.push(`- [${it.type}:${it.id}] ${it.title}`)
      lines.push(`  ${meta([it.author, it.stats, fmtTime(it.readTime), it.url])}`)
      if (it.summary) lines.push(`  ${indentLines(it.summary, '  ')}`)
    }
    return lines.join('\n')
  }

  if (v.source === 'hot_search') {
    const lines = [`[知乎热搜] count=${v.count}`]
    for (const it of v.items || []) {
      const heat = it.heatText ? ` (${it.heatText})` : (it.heatScore ? ` (${it.heatScore})` : '')
      lines.push(`${it.rank}. ${it.query}${heat}${it.label ? ` [${it.label}]` : ''}`)
    }
    return lines.join('\n')
  }

  if (v.source === 'recent_followees') {
    const lines = [`[近期有动态的关注] account=${v.account} count=${v.count} unreadTotal=${v.totalUnreadCount}`]
    for (const it of v.items || []) {
      lines.push(`- ${meta([fmtAuthor(it.name, it.urlToken), it.unreadCount ? `未读${it.unreadCount}` : '', it.headline, it.url])}`)
    }
    return lines.join('\n')
  }

  if (String(args?.source || '').toLowerCase() === 'hot' || Array.isArray(v.items?.[0]?.answers)) {
    const lines = [`[知乎热榜] account=${v.account} count=${v.count}`]
    for (const q of v.items || []) {
      lines.push(`${q.rank}. #${q.questionId} ${meta([q.title, q.heat, q.url])}`)
      if (q.questionExcerpt) lines.push(`   问题摘要: ${indentLines(q.questionExcerpt, '   ')}`)
      if (q.answersError) lines.push(`   获取回答失败: ${q.answersError}`)
      for (const a of q.answers || []) {
        lines.push(
          `   - #${a.answerId} | ${meta([
            fmtAuthor(a.author, a.authorUrlToken),
            a.voteupCount ? `👍${a.voteupCount}` : '',
            a.commentCount ? `💬${a.commentCount}` : '',
            fmtTime(a.createdTime),
            a.url,
          ])}`
        )
        if (a.content) lines.push(`     ${indentLines(a.content, '     ')}`)
        pushImages(lines, a, '     ')
      }
    }
    return lines.join('\n')
  }

  const isFollow = String(args?.source || '').toLowerCase() === 'follow' || v.nextCursor !== undefined
  const lines = [
    `[${isFollow ? '关注动态' : '主页推荐'}] account=${v.account} ${fmtPaging(v)}${v.skippedPaidOrAd ? ` skipped=${v.skippedPaidOrAd}` : ''}`,
  ]
  for (const it of v.items || []) {
    const tag = it.actionText || `[${it.type}]`
    lines.push(`${it.index}. ${meta([tag, it.title, it.id ? `#${it.id}` : ''])}`)
    lines.push(
      `   ${meta([
        fmtAuthor(it.author, it.authorUrlToken),
        it.voteupCount ? `👍${it.voteupCount}` : '',
        it.commentCount ? `💬${it.commentCount}` : '',
        fmtTime(it.createdTime),
        it.url,
      ])}`
    )
    if (it.content) lines.push(`   ${indentLines(it.content, '   ')}`)
    pushImages(lines, it, '   ')
  }
  return lines.join('\n')
}

function formatSearch(v) {
  const lines = [`[搜索:${v.type}] query=${v.query} ${fmtPaging(v)}`]
  for (const it of v.items || []) {
    if (it.type === 'people') {
      lines.push(
        `- ${meta([
          fmtAuthor(it.name, it.urlToken),
          `粉丝${it.followerCount} 回答${it.answerCount} 文章${it.articlesCount} 赞${it.voteupCount}`,
          it.headline,
          it.url,
        ])}`
      )
    } else if (it.type === 'salt_section') {
      lines.push(
        `- ${meta([
          it.title,
          it.author || it.fromWork,
          it.finishLabel,
          (it.tags || []).join('/'),
          it.skuId ? `sku=${it.skuId}` : '',
          it.sectionId ? `sec=${it.sectionId}` : '',
          fmtTime(it.publishTime),
          it.url,
        ])}`
      )
      if (it.excerpt) lines.push(`  ${indentLines(it.excerpt, '  ')}`)
    } else {
      lines.push(`- [${it.type}:${it.id}]${it.isPaid ? '[付费]' : ''} ${it.title}`)
      lines.push(
        `  ${meta([
          fmtAuthor(it.author, it.authorUrlToken),
          it.voteupCount ? `👍${it.voteupCount}` : '',
          it.commentCount ? `💬${it.commentCount}` : '',
          it.url,
        ])}`
      )
      if (it.excerpt) lines.push(`  ${indentLines(it.excerpt, '  ')}`)
    }
  }
  return lines.join('\n')
}

function formatRead(v) {
  if (v.kind === 'batch') {
    const head = meta([
      `[批量读取] 成功=${v.succeeded}/${v.count}`,
      v.failed ? `失败=${v.failed}` : '',
      `每条上限=${v.maxChars}字`,
      v.compact ? 'compact' : '',
      v.truncatedCount ? `超出上限已略去${v.truncatedCount}条` : '',
      v.aborted ? `已中止(${v.abortErrorCode}: 跳过${v.skipped}条)` : '',
    ])
    const lines = [head]
    for (let i = 0; i < (v.items || []).length; i++) {
      const it = v.items[i]
      if (!it.ok) {
        lines.push(`\n${i + 1}. [ERROR:${it.errorCode || 'ERR'}] ${it.input} — ${it.error || '读取失败'}`)
        continue
      }
      if (it.repeatQuestion && it.kind === 'answer') {
        const subLines = [
          `\n${i + 1}. [answer:${it.id}] (同上题)`,
          `   ${meta([fmtAuthor(it.author, it.authorUrlToken), it.voteupCount ? `👍${it.voteupCount}` : '', it.commentCount ? `💬${it.commentCount}` : '', fmtTime(it.createdTime), it.url])}`,
        ]
        if (it.truncated) subLines.push(`   分段: 0..${it.nextOffset ?? it.totalLength}/${it.totalLength}字 (nextOffset=${it.nextOffset})`)
        if (it.content) subLines.push(`   ${indentLines(it.content, '   ')}`)
        pushImages(subLines, it, '   ')
        lines.push(subLines.join('\n'))
      } else {
        lines.push(`\n${i + 1}. ${formatRead(it)}`)
      }
    }
    return lines.join('\n')
  }

  if (v.kind === 'salt_catalog') {
    const lines = [
      `[盐言目录:${v.skuId}] ${meta([
        v.title || v.queryTitle,
        v.wordCount,
        v.likeCount,
        v.commentCount,
        v.progress,
        fmtPaging(v),
      ])}`,
    ]
    for (const ch of v.chapters || []) {
      const chMeta = meta([ch.isFree ? '免费' : '', ch.wordCount, ch.commentCount, ch.progress])
      lines.push(`${ch.index}. [${ch.id}] ${ch.title}${chMeta ? ` (${chMeta})` : ''}`)
    }
    return lines.join('\n')
  }

  if (v.kind === 'collection') {
    const lines = [
      `[收藏夹评估:${v.id}] ${meta([
        v.title,
        v.creator ? `创建者:${v.creator}` : '',
        `关注${v.followerCount}`,
        `条目${v.itemCount}`,
        `抽样${v.sampledCount}(付费${v.paidInSample},均赞${v.avgVotesInSample})`,
        v.url,
      ])}`,
    ]
    if (v.description) lines.push(`简介: ${v.description}`)
    for (const s of v.samples || []) {
      lines.push(`- [${s.type}]${s.isPaid ? '[付费]' : ''} ${meta([s.title, fmtAuthor(s.author, s.authorUrlToken), s.voteupCount ? `👍${s.voteupCount}` : '', s.url])}`)
      if (s.excerpt) lines.push(`  ${indentLines(s.excerpt, '  ')}`)
    }
    return lines.join('\n')
  }

  if (v.kind === 'column') {
    const lines = [
      `[专栏评估:${v.id}] ${meta([
        v.title,
        v.author ? fmtAuthor(v.author, v.authorUrlToken) : '',
        `文章${v.articlesCount}`,
        `关注${v.followers}`,
        `赞${v.voteupCount}`,
        v.url,
      ])}`,
    ]
    if (v.description) lines.push(`简介: ${v.description}`)
    for (const s of v.samples || []) {
      lines.push(`- [${s.type}] ${meta([s.title, s.voteupCount ? `👍${s.voteupCount}` : '', s.url])}`)
      if (s.excerpt) lines.push(`  ${indentLines(s.excerpt, '  ')}`)
    }
    return lines.join('\n')
  }

  if (v.kind === 'salt_or_work') {
    const lines = [`[盐言评估] ${meta([`query=${v.query}`, v.url])}`]
    const m = v.metadata
    if (m) {
      lines.push(
        `作品: ${meta([
          m.skuTitle,
          m.author,
          m.finishLabel,
          (m.tags || []).join('/'),
          m.wordCount,
          m.likeCount,
          m.commentCount,
          m.progress,
          m.chapterCount ? `共${m.chapterCount}章` : '',
          m.skuId ? `sku=${m.skuId}` : '',
          m.sectionId ? `sec=${m.sectionId}` : '',
          fmtTime(m.publishTime),
        ])}`
      )
      if (m.excerpt) lines.push(`摘要: ${m.excerpt}`)
      if (Array.isArray(m.chapters) && m.chapters.length) {
        const totalCap = m.chapterCount && m.chapterCount > m.chapters.length ? `/${m.chapterCount}` : ''
        lines.push(`目录(${m.chapters.length}${totalCap}):`)
        for (const ch of m.chapters) {
          const chMeta = meta([ch.isFree ? '免费' : '', ch.wordCount, ch.commentCount, ch.progress])
          lines.push(`  ${ch.index}. [${ch.id}] ${ch.title}${chMeta ? ` (${chMeta})` : ''}`)
        }
      }
    }
    pushTopComments(lines, v.topComments, '')
    if (Array.isArray(v.communityReviews) && v.communityReviews.length) {
      lines.push(`社区讨论(${v.communityReviews.length}):`)
      for (const r of v.communityReviews) {
        lines.push(`- [${r.type}:${r.id}] ${meta([r.title, fmtAuthor(r.author, r.authorUrlToken), r.voteupCount ? `👍${r.voteupCount}` : '', r.commentCount ? `💬${r.commentCount}` : '', r.url])}`)
        if (r.snippet) lines.push(`  ${indentLines(r.snippet, '  ')}`)
      }
    }
    if (v.commentsHint) lines.push(`提示: ${v.commentsHint}`)
    return lines.join('\n')
  }

  if (['salt_answer', 'answer_evaluation', 'salt_article', 'article_evaluation'].includes(v.kind)) {
    const lines = [`[${v.kind}:${v.id}]${v.isPaid ? '[付费]' : ''} ${v.questionTitle || v.title || ''}`]
    lines.push(
      `作者: ${meta([
        fmtAuthor(v.author, v.authorUrlToken),
        v.authorHeadline,
        v.voteupCount ? `👍${v.voteupCount}` : '',
        v.commentCount ? `💬${v.commentCount}` : '',
        v.url,
      ])}`
    )
    if (v.questionDetail) lines.push(`问题补充: ${v.questionDetail}`)
    lines.push(`试读(${v.trialCharLength || 0}字):\n${v.trialContent || ''}`)
    pushImages(lines, v, '')
    pushTopComments(lines, v.topComments, '')
    return lines.join('\n')
  }

  if (v.kind === 'question') {
    const lines = [`[question:${v.id}] ${meta([v.title, `回答${v.answerCount}`, v.url])}`]
    if (v.detail) lines.push(`详情: ${v.detail}`)
    pushImages(lines, v, '')
    for (const a of v.answers || []) {
      lines.push(`- #${a.answerId} | ${meta([fmtAuthor(a.author, a.authorUrlToken), a.voteupCount ? `👍${a.voteupCount}` : '', fmtTime(a.createdTime), a.url])}`)
      if (a.content) lines.push(`  ${indentLines(a.content, '  ')}`)
      pushImages(lines, a, '  ')
    }
    return lines.join('\n')
  }

  if (v.kind === 'member') {
    const lines = [
      `[member:${v.urlToken}] ${meta([
        v.name,
        v.isOrg ? '[机构]' : '',
        `粉丝${v.followerCount} 回答${v.answerCount} 文章${v.articlesCount}`,
        v.url,
      ])}`,
    ]
    if (v.headline) lines.push(`头衔: ${v.headline}`)
    if (v.description) lines.push(`简介: ${v.description}`)
    return lines.join('\n')
  }

  // answer / article / pin
  const lines = [`[${v.kind}:${v.id}] ${v.questionTitle || v.title || ''}`.trim()]
  lines.push(
    `作者: ${meta([
      fmtAuthor(v.author, v.authorUrlToken),
      v.authorHeadline,
      v.voteupCount ? `👍${v.voteupCount}` : '',
      v.likeCount ? `👍${v.likeCount}` : '',
      v.commentCount ? `💬${v.commentCount}` : '',
      fmtTime(v.createdTime),
      v.url,
    ])}`
  )
  if (v.questionDetail) lines.push(`问题补充: ${v.questionDetail}`)
  if (v.truncated || (v.offset && v.offset > 0)) {
    lines.push(
      `分段: ${v.offset}..${v.nextOffset ?? v.totalLength}/${v.totalLength}字${v.truncated ? ` (nextOffset=${v.nextOffset})` : ' (已读完)'}`
    )
  }
  if (v.content) lines.push(`\n${v.content}`)
  pushImages(lines, v, '')
  pushTopComments(lines, v.topComments, '')
  return lines.join('\n')
}

function formatDiscussion(v) {
  if (Array.isArray(v.answers)) {
    const lines = [
      `[question:${v.questionId}] ${meta([
        v.title,
        v.answerCount !== undefined ? `回答${v.answerCount}` : '',
        v.followerCount !== undefined ? `关注${v.followerCount}` : '',
        `order=${v.order}`,
        `count=${v.count}`,
        v.skippedPaid ? `跳过付费${v.skippedPaid}` : '',
        v.isEnd ? '已到底' : `nextCursor=${v.nextCursor}`,
        v.url,
      ])}`,
    ]
    if (v.detail) lines.push(`问题详情: ${v.detail}`)
    for (const a of v.answers) {
      lines.push(
        `- #${a.answerId} | ${meta([
          fmtAuthor(a.author, a.authorUrlToken),
          a.authorHeadline,
          a.voteupCount ? `👍${a.voteupCount}` : '',
          a.commentCount ? `💬${a.commentCount}` : '',
          fmtTime(a.createdTime),
          a.isPaid ? '[付费]' : '',
          a.url,
        ])}`
      )
      if (a.content) lines.push(`  ${indentLines(a.content, '  ')}`)
      pushImages(lines, a, '  ')
    }
    return lines.join('\n')
  }

  const filterTag = v.filter
    ? ` filter=${meta([v.filter.onlyAuthor ? 'onlyAuthor' : '', v.filter.keyword ? `kw="${v.filter.keyword}"` : ''])}`
    : ''
  const scanTag = v.pagesScanned ? ` scanned=${v.pagesScanned}页` : ''
  const lines = [
    `[${v.targetType}:${v.targetId}] order=${v.order}${filterTag}${scanTag} total=${v.totalCount} count=${v.count}${v.aborted ? ` 中止:${v.abortErrorCode}` : ''}${v.isEnd ? ' (已到底)' : ` nextOffset=${v.nextOffset}`}`,
  ]
  if (v.note) lines.push(`说明: ${v.note}`)
  if (v.rootComment) {
    const r = v.rootComment
    lines.push(
      `根评 #${r.id} | ${meta([
        fmtAuthor(r.author, r.authorUrlToken) + (r.isAuthor ? '[作者]' : ''),
        r.ipInfo,
        r.likeCount ? `👍${r.likeCount}` : '',
        r.replyCount ? `💬${r.replyCount}` : '',
        fmtTime(r.createdTime),
      ])}`
    )
    lines.push(`  ${indentLines(r.content, '  ')}`)
    pushImages(lines, r, '  ')
  }
  if ((v.comments || []).some((c) => c.hasMoreReplies)) {
    lines.push('提示: 标 💬N+ 的评论含更多楼中楼，可传评论id + type="comment" 展开')
  }
  if (v.targetType !== 'comment' && (v.comments || []).some((c) => String(c.content || '').endsWith('…(已截断)'))) {
    lines.push('提示: 标 …(已截断) 的主评可传评论id + type="comment" 读取全文')
  }
  for (const c of v.comments || []) {
    if (v.targetType === 'comment') {
      const who = fmtAuthor(c.author, c.authorUrlToken) + (c.isAuthor ? '[作者]' : '') + (c.replyToAuthor ? `→${c.replyToAuthor}` : '')
      lines.push(`- #${c.id} | ${meta([who, c.ipInfo, c.likeCount ? `👍${c.likeCount}` : '', fmtTime(c.createdTime)])}`)
      lines.push(`  ${indentLines(c.content, '  ')}`)
      pushImages(lines, c, '  ')
    } else {
      lines.push(
        `- #${c.id} | ${meta([
          fmtAuthor(c.author, c.authorUrlToken) + (c.isAuthor ? '[作者]' : ''),
          c.ipInfo,
          c.likeCount ? `👍${c.likeCount}` : '',
          c.replyCount ? `💬${c.replyCount}${c.hasMoreReplies ? '+' : ''}` : '',
          fmtTime(c.createdTime),
        ])}`
      )
      lines.push(`  ${indentLines(c.content, '  ')}`)
      pushImages(lines, c, '  ')
      for (const sc of c.childComments || []) {
        const who = fmtAuthor(sc.author, sc.authorUrlToken) + (sc.isAuthor ? '[作者]' : '') + (sc.replyToAuthor ? `→${sc.replyToAuthor}` : '')
        lines.push(
          `  - #${sc.id} | ${meta([who, sc.ipInfo, sc.likeCount ? `👍${sc.likeCount}` : '', fmtTime(sc.createdTime)])}: ${sc.content || ''}`
        )
        pushImages(lines, sc, '    ')
      }
    }
  }
  return lines.join('\n')
}

function formatMemberListItem(lt, it) {
  if (lt === 'pins') {
    const lines = [
      `- [pin:${it.id}] ${meta([
        it.likeCount ? `👍${it.likeCount}` : '',
        it.repinCount ? `转发${it.repinCount}` : '',
        it.commentCount ? `💬${it.commentCount}` : '',
        fmtTime(it.createdTime),
        it.url,
      ])}`,
    ]
    if (it.text) lines.push(`  ${indentLines(it.text, '  ')}`)
    pushImages(lines, it, '  ')
    return lines
  }
  if (lt === 'followees' || lt === 'followers') {
    const rel = [it.isFollowing ? '已关注' : '', it.isFollowed ? '已粉我' : ''].filter(Boolean).join('/')
    return [
      `- ${meta([
        fmtAuthor(it.name, it.urlToken),
        it.isOrg ? '[机构]' : '',
        rel,
        it.followerCount !== undefined ? `粉丝${it.followerCount}` : '',
        it.answerCount !== undefined ? `回答${it.answerCount}` : '',
        it.headline,
        it.url,
      ])}`,
    ]
  }
  if (lt === 'following_columns') {
    return [
      `- [column:${it.id}] ${meta([
        it.title,
        it.author ? fmtAuthor(it.author, it.authorUrlToken) : '',
        `文章${it.articlesCount} 关注${it.followers} 赞${it.voteupCount}`,
        fmtTime(it.updatedTime),
        it.url,
      ])}${it.intro ? `\n  ${it.intro}` : ''}`,
    ]
  }
  if (lt === 'following_questions') {
    return [
      `- [q:${it.id}] ${meta([
        it.title,
        it.questionType && it.questionType !== 'normal' ? it.questionType : '',
        fmtTime(it.updatedTime),
        it.url,
      ])}`,
    ]
  }
  if (lt === 'following_favlists') {
    return [
      `- [${it.id}] ${meta([
        it.title,
        it.creator ? fmtAuthor(it.creator, it.creatorUrlToken) : '',
        `${it.itemCount}条`,
        it.isPublic ? '公开' : '私密',
        `关注${it.followerCount}`,
        fmtTime(it.updatedTime),
        it.url,
      ])}${it.description ? `\n  ${it.description}` : ''}`,
    ]
  }
  if (lt === 'included_articles') {
    return [
      `- [p:${it.id}] ${meta([it.title, it.voteupCount ? `👍${it.voteupCount}` : '', it.commentCount ? `💬${it.commentCount}` : '', it.url])}${it.excerpt ? `\n  ${it.excerpt}` : ''}`,
    ]
  }
  if (lt === 'column_contributions') {
    return [
      `- [column:${it.id}] ${meta([
        it.title,
        it.author ? fmtAuthor(it.author, it.authorUrlToken) : '',
        `投稿${it.contributionsCount} 总条目${it.itemsCount} 关注${it.followers}`,
        fmtTime(it.updatedTime),
        it.url,
      ])}${it.intro ? `\n  ${it.intro}` : ''}`,
    ]
  }
  if (lt === 'published_articles') {
    return [
      `- [p:${it.id}] ${meta([
        it.title,
        `阅读${it.readCount} 赞${it.voteupCount} 喜欢${it.likeCount} 藏${it.collectCount} 评${it.commentCount}${it.reviewingCommentCount ? `(审${it.reviewingCommentCount})` : ''}`,
        fmtTime(it.createdTime),
        it.url,
      ])}${it.excerpt ? `\n  ${it.excerpt}` : ''}`,
    ]
  }
  return [JSON.stringify(it)]
}

function formatMember(v) {
  if (v.kind === 'member_candidates') {
    const lines = [`[用户候选] query=${v.query} count=${v.count}`, v.message]
    for (const c of v.candidates || []) {
      lines.push(`- ${meta([fmtAuthor(c.name, c.urlToken), `粉丝${c.followerCount} 回答${c.answerCount} 文章${c.articlesCount} 赞${c.voteupCount}`, c.headline, c.url])}`)
    }
    return lines.join('\n')
  }

  const m = v.member || {}
  if (v.mode === 'member_search') {
    const lines = [
      `[用户内搜索:${fmtAuthor(m.name, m.urlToken)}] keyword="${v.keyword}" ${fmtPaging(v)}`,
    ]
    if (v.note) lines.push(`说明: ${v.note}`)
    for (const it of v.items || []) {
      lines.push(
        `- [${it.type}:${it.id}] ${meta([
          it.title || '(无标题)',
          it.voteupCount ? `👍${it.voteupCount}` : '',
          it.commentCount ? `💬${it.commentCount}` : '',
          fmtTime(it.createdTime),
          it.url,
        ])}`
      )
      if (it.excerpt) lines.push(`  ${indentLines(it.excerpt, '  ')}`)
    }
    return lines.join('\n')
  }
  if (v.listType) {
    const lines = [
      `[用户:${fmtAuthor(m.name, m.urlToken)}] listType=${v.listType} ${fmtPaging(v)}`,
    ]
    if (v.note) lines.push(`说明: ${v.note}`)
    for (const it of v.items || []) {
      lines.push(...formatMemberListItem(v.listType, it))
    }
    return lines.join('\n')
  }

  const rel = [m.isFollowing ? '已关注' : '', m.isFollowed ? '已粉我' : '', m.isBlocking ? '已拉黑' : ''].filter(Boolean).join('/')
  const lines = [
    `[答主:${fmtAuthor(m.name, m.urlToken)}]${m.isOrg ? '[机构]' : ''}${rel ? ` (${rel})` : ''}`,
    `统计: 关注${m.followingCount} 粉丝${m.followerCount} 回答${m.answerCount} 文章${m.articlesCount} 获赞${m.voteupCount} 收藏${m.favoritedCount} | ${m.url}`,
  ]
  const profileLine = meta([
    m.gender,
    m.ipInfo,
    m.locations?.length ? `居住:${m.locations.join('/')}` : '',
    m.business ? `行业:${m.business}` : '',
    m.badgeTitle ? `认证:${m.badgeTitle}` : '',
    m.educations?.length ? `教育:${m.educations.join('；')}` : '',
    m.employments?.length ? `职业:${m.employments.join('；')}` : '',
  ])
  if (profileLine) lines.push(`资料: ${profileLine}`)
  if (m.headline) lines.push(`头衔: ${m.headline}`)
  if (m.description) lines.push(`简介: ${m.description}`)
  if (Array.isArray(v.otherCandidates) && v.otherCandidates.length) {
    lines.push(`同名候选: ${v.otherCandidates.map((c) => `${fmtAuthor(c.name, c.urlToken)}(赞${c.voteupCount})`).join('、')}`)
  }

  lines.push(`近期动态(${v.activitiesCount}${v.activitiesNextCursor ? `, nextCursor=${v.activitiesNextCursor}` : ''}):`)
  for (const act of v.activities || []) {
    lines.push(
      `- ${meta([
        act.actionText || act.verb,
        `[${act.type}:${act.id}]`,
        act.title,
        act.author ? fmtAuthor(act.author, act.authorUrlToken) : '',
        act.voteupCount ? `👍${act.voteupCount}` : '',
        act.commentCount ? `💬${act.commentCount}` : '',
        fmtTime(act.createdTime),
        act.url,
      ])}`
    )
    if (act.content) lines.push(`  ${indentLines(act.content, '  ')}`)
    pushImages(lines, act, '  ')
  }

  lines.push(`原创作品(${v.worksCount}, sortBy=${v.sortBy}):`)
  for (const w of v.works || []) {
    if (w.refInActivities) {
      lines.push(
        `- [${w.type}:${w.id}] ${meta([
          w.title,
          w.voteupCount ? `👍${w.voteupCount}` : '',
          w.commentCount ? `💬${w.commentCount}` : '',
          fmtTime(w.createdTime),
          `正文见上方动态#${w.id}`,
          w.imageCount ? `含${w.imageCount}图${w.imagesTruncated ? '+' : ''}` : '',
          w.url,
        ])}`
      )
    } else {
      lines.push(
        `- [${w.type}:${w.id}]${w.isPaid ? '[付费]' : ''} ${meta([
          w.title,
          w.readCount !== undefined ? `阅读${w.readCount}` : '',
          w.voteupCount ? `👍${w.voteupCount}` : '',
          w.likeCount ? `喜欢${w.likeCount}` : '',
          w.collectCount ? `收藏${w.collectCount}` : '',
          w.commentCount ? `💬${w.commentCount}` : '',
          fmtTime(w.createdTime),
          w.url,
        ])}`
      )
      if (w.content) lines.push(`  ${indentLines(w.content, '  ')}`)
      pushImages(lines, w, '  ')
    }
  }
  if (v.note) lines.push(`说明: ${v.note}`)
  return lines.join('\n')
}

function formatCollection(v) {
  if (v.mode === 'following_collections') {
    return formatMember({ ...v, listType: 'following_favlists' })
  }
  if (v.mode === 'list_collections') {
    const ownerTag = v.account ? `${v.account}(@${v.urlToken})` : `@${v.urlToken}`
    const lines = [`[收藏夹列表] ${ownerTag} ${fmtPaging(v)}`]
    for (const c of v.collections || []) {
      lines.push(
        `- [${c.id}] ${meta([
          c.title,
          `${c.itemCount}条`,
          c.isPublic ? '公开' : '私密',
          c.isDefault ? '默认' : '',
          c.followerCount ? `关注${c.followerCount}` : '',
          fmtTime(c.updatedTime),
          c.description,
        ])}`
      )
    }
    return lines.join('\n')
  }
  if (v.mode === 'collection_items') {
    const lines = [`[收藏夹:${v.collectionId}] ${fmtPaging(v)} | ${v.url}`]
    for (const it of v.items || []) {
      lines.push(
        `${it.index}. [${it.type}:${it.id}]${it.isPaid ? '[付费]' : ''} ${meta([
          it.title,
          fmtAuthor(it.author, it.authorUrlToken),
          it.voteupCount ? `👍${it.voteupCount}` : '',
          it.commentCount ? `💬${it.commentCount}` : '',
          fmtTime(it.createdTime),
          it.url,
        ])}`
      )
      if (it.content) lines.push(`   ${indentLines(it.content, '   ')}`)
      pushImages(lines, it, '   ')
    }
    return lines.join('\n')
  }
  if (v.mode === 'contains' || (v.targetId && Array.isArray(v.collections))) {
    const all = v.collections || []
    const favs = all.filter((c) => c.isFavorited)
    const favCount = v.favoritedCount ?? favs.length
    const total = v.totalCollections ?? all.length
    const lines = [`[所属收藏夹] ${v.targetType}:${v.targetId} | 已收入 ${favCount}/${total} 个收藏夹`]
    for (const c of favs) {
      lines.push(`- ✓ [${c.id}] ${meta([c.title, `${c.itemCount}条`, c.isPublic ? '公开' : '私密', c.url])}`)
    }
    if (total > favs.length) {
      lines.push(`（其余 ${total - favs.length} 个收藏夹未收录；查看全部夹可用 action="list"）`)
    }
    return lines.join('\n')
  }
  if (v.action === 'create' || v.action === 'update') {
    const c = v.collection || {}
    return `[收藏夹${v.action === 'create' ? '已新建' : '已更新'}] [${c.id}] ${meta([
      c.title,
      c.isPublic ? '公开' : '私密',
      `${c.itemCount}条`,
      fmtTime(c.updatedTime || c.createdTime),
      c.url,
      c.description ? `简介:${c.description}` : '',
    ])}`
  }
  if (v.action === 'delete') {
    return `[收藏夹已删除] ${meta([
      `id=${v.collectionId}`,
      v.title,
      v.previousItemCount !== undefined ? `原${v.previousItemCount}条` : '',
    ])}`
  }
  if (v.action === 'add' || v.action === 'remove') {
    const lines = [
      `[收藏夹${v.action === 'add' ? '添加' : '移出'}] collectionId=${v.collectionId} | 成功=${v.succeeded}/${v.total}${v.failed ? ` 失败=${v.failed}` : ''}${v.aborted ? ` | 已中止(${v.abortErrorCode}: ${v.abortError}, 跳过${v.skipped})` : ''}`,
    ]
    for (const r of v.results || []) {
      lines.push(`- [${r.type}:${r.id}] ${r.ok ? 'OK' : `FAIL ${r.errorCode || ''}: ${r.error || ''}`}`)
    }
    return lines.join('\n')
  }
  return JSON.stringify(v)
}

function formatDraft(v) {
  if (v.action === 'list') {
    if (v.status === 'published') {
      const lines = [`[已发布专栏文章] ${fmtPaging(v)}`]
      for (const a of v.articles || []) {
        lines.push(
          `- [p:${a.articleId}] ${meta([
            a.title,
            `阅读${a.readCount} 赞${a.voteupCount} 喜欢${a.likeCount} 藏${a.collectCount} 评${a.commentCount}${a.reviewingCommentCount ? `(审${a.reviewingCommentCount})` : ''}`,
            fmtTime(a.updatedTime || a.createdTime),
            a.url,
          ])}`
        )
        if (a.summary) lines.push(`  ${a.summary}`)
      }
      return lines.join('\n')
    }
    if (v.kind === 'answer') {
      const lines = [`[回答草稿列表] ${fmtPaging(v)}`]
      for (const d of v.drafts || []) {
        lines.push(`- [q:${d.questionId}] ${meta([d.questionTitle, `${d.wordCount}字`, `更新:${fmtTime(d.updatedTime)}`, d.questionUrl])}`)
        if (d.excerpt) lines.push(`  ${d.excerpt}`)
      }
      return lines.join('\n')
    }
    const lines = [`[文章草稿列表] ${fmtPaging(v)}`]
    for (const d of v.drafts || []) {
      lines.push(
        `- [p:${d.articleId}] ${meta([
          d.title || '(无标题)',
          d.charLength !== undefined ? `${d.charLength}字` : '',
          `更新:${fmtTime(d.updatedTime)}`,
          d.source,
          d.editUrl,
        ])}`
      )
      if (d.summary) lines.push(`  ${d.summary}`)
    }
    if (v.note) lines.push(`说明: ${v.note}`)
    return lines.join('\n')
  }

  if (v.action === 'get') {
    if (v.questionId) {
      return `[回答草稿] ${meta([`q:${v.questionId}`, `hasDraft=${v.hasDraft}`, `${v.charLength}字`, `更新:${fmtTime(v.updatedTime)}`, v.questionUrl])}\n${v.contentText || '(空)'}`
    }
    return `[文章草稿] ${meta([`p:${v.articleId}`, v.title || '(无标题)', `state=${v.state}`, `${v.charLength}字`, `更新:${fmtTime(v.updatedTime)}`, v.editUrl])}\n${v.contentText || '(空)'}`
  }

  if (v.action === 'save') {
    if (v.conflict) {
      const ex = v.existingDraft || {}
      return `[草稿保存冲突] ${v.hint}\n已有草稿(${ex.charLength || 0}字): ${ex.contentText || ex.summary || '(无)'}`
    }
    return `[草稿已保存] ${meta([
      `mode=${v.mode}`,
      v.questionId ? `q:${v.questionId}` : `p:${v.articleId}`,
      v.title,
      `${v.draftCharLength}字`,
      fmtTime(v.updatedTime),
      v.editUrl || v.questionUrl,
      '未公开发布',
    ])}`
  }

  if (v.action === 'delete') {
    return `[草稿已删除] ${v.questionId ? `q:${v.questionId} | ${v.questionUrl}` : `p:${v.articleId} | ${v.editUrl}`}`
  }

  return JSON.stringify(v)
}

function formatImages(v) {
  const items = Array.isArray(v.items) ? v.items : []
  const total = v.requestedCount ?? items.length
  const okCount = v.downloadedCount ?? items.filter((x) => x.ok).length
  const failedCount = total - okCount
  const lines = [
    `[图片下载] 成功=${okCount}/${total}${failedCount > 0 ? ` 失败=${failedCount}` : ''}`,
  ]
  for (const it of items) {
    lines.push(
      `- [${it.index}] ${it.ok ? `${it.localPath}${it.cached ? ' (缓存)' : ''}` : `FAIL: ${it.error || '失败'} (${it.url})`}`
    )
  }
  if (okCount > 0) lines.push('(可直接用 read_image 查看以上 localPath)')
  return lines.join('\n')
}

export function formatToolOutput(toolName, args, value) {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return String(value ?? '')
  try {
    if (value.ok === false) return formatError(value)
    switch (toolName) {
      case 'zhihu_account':
        return formatAccount(value)
      case 'zhihu_feed':
        return formatFeed(args, value)
      case 'zhihu_search':
        return formatSearch(value)
      case 'zhihu_read':
        return formatRead(value)
      case 'zhihu_discussion':
        return formatDiscussion(value)
      case 'zhihu_member':
        return formatMember(value)
      case 'zhihu_collection':
        return formatCollection(value)
      case 'zhihu_draft':
        return formatDraft(value)
      case 'zhihu_download_images':
        return formatImages(value)
      default:
        return JSON.stringify(value)
    }
  } catch {
    return JSON.stringify(value)
  }
}
