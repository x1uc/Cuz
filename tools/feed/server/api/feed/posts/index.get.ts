import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, like, lte, notInArray, or, sql, type SQL } from 'drizzle-orm'
import * as feedSchema from '../../../db/schema'
import { feedAttachments, feedPosts, type FeedAttachmentKind } from '../../../db/schema'
import { serializeFeedPost, type SerializedFeedPost } from '../../../lib/media'

const VALID_KINDS = new Set<FeedAttachmentKind>(['image', 'video', 'audio', 'document', 'other'])

function parseDateParam(value: unknown): Date | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const raw = String(value).trim()
  if (!raw) return null
  const asNum = Number(raw)
  if (Number.isFinite(asNum)) {
    const d = new Date(asNum)
    return Number.isNaN(d.getTime()) ? null : d
  }
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? null : d
}

function parseBoolParam(value: unknown): boolean | null {
  if (value === 'true' || value === '1') return true
  if (value === 'false' || value === '0') return false
  return null
}

function formatAsMarkdown(items: SerializedFeedPost[]): string {
  if (items.length === 0) return '（无匹配博文）\n'
  return items
    .map((post) => {
      const lines: string[] = []
      const authorText = [post.authorName, post.authorHandle].filter(Boolean).join(' ')
      const header = `## ${post.publishedAt} [${post.source}]${authorText ? ` ${authorText}` : ''}${post.isPinned ? ' [置顶]' : ''} (${post.id})`
      lines.push(header)
      if (post.sourceUrl) {
        lines.push(`原帖链接: ${post.sourceUrl}`)
      }
      if (post.content) {
        lines.push('', post.content)
      }
      if (post.userComment) lines.push('', '我的评论', post.userComment)
      if (post.aiInsight) {
        const meta = [post.aiInsightModel, post.aiInsightAt].filter(Boolean).join(' · ')
        lines.push('', `AI 见解${meta ? ` (${meta})` : ''}:`, post.aiInsight)
      }
      if (post.attachments.length > 0) {
        lines.push('', '附件:')
        for (const att of post.attachments) {
          lines.push(`- [${att.kind}] ${att.originalName} (${att.sizeBytes} bytes) -> ${att.url}`)
          if (att.transcript) {
            lines.push(`  转写/摘要: ${att.transcript}`)
          }
        }
      }
      return lines.join('\n')
    })
    .join('\n\n---\n\n')
    .concat('\n')
}

export default defineEventHandler(async (event) => {
  await ensureSqlitePragmas()
  const db = useSqliteDb(feedSchema)

  const query = getQuery(event)
  const search = typeof query.q === 'string' ? query.q.trim() : ''
  const source = typeof query.source === 'string' ? query.source.trim() : ''
  const kindRaw = typeof query.kind === 'string' ? query.kind.trim().toLowerCase() : ''
  const kind = VALID_KINDS.has(kindRaw as FeedAttachmentKind) ? (kindRaw as FeedAttachmentKind) : null
  const since = parseDateParam(query.since)
  const until = parseDateParam(query.until)
  const pinned = parseBoolParam(query.pinned)
  const hasAttachments = parseBoolParam(query.hasAttachments)
  const hasInsight = parseBoolParam(query.hasInsight)
  const includeArchived = parseBoolParam(query.includeArchived) === true
  const format = typeof query.format === 'string' ? query.format.trim().toLowerCase() : 'json'

  const limitRaw = Number(query.limit ?? 30)
  const offsetRaw = Number(query.offset ?? 0)
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 200) : 30
  const offset = Number.isFinite(offsetRaw) ? Math.max(offsetRaw, 0) : 0

  const conditions: SQL[] = []

  if (!includeArchived) conditions.push(eq(feedPosts.isArchived, false))
  if (source) conditions.push(eq(feedPosts.source, source))
  if (pinned !== null) conditions.push(eq(feedPosts.isPinned, pinned))
  if (since) conditions.push(gte(feedPosts.publishedAt, since))
  if (until) conditions.push(lte(feedPosts.publishedAt, until))
  if (hasInsight === true) conditions.push(isNotNull(feedPosts.aiInsight))
  else if (hasInsight === false) conditions.push(isNull(feedPosts.aiInsight))

  if (kind) {
    const matched = await db
      .select({ postId: feedAttachments.postId })
      .from(feedAttachments)
      .where(eq(feedAttachments.kind, kind))
    const ids = Array.from(new Set(matched.map((r) => r.postId)))
    if (ids.length === 0) {
      if (format === 'markdown' || format === 'md' || format === 'text') {
        setHeader(event, 'Content-Type', 'text/markdown; charset=utf-8')
        return formatAsMarkdown([])
      }
      return { items: [], total: 0, hasMore: false }
    }
    conditions.push(inArray(feedPosts.id, ids))
  } else if (hasAttachments !== null) {
    const withAtts = await db.select({ postId: feedAttachments.postId }).from(feedAttachments)
    const ids = Array.from(new Set(withAtts.map((r) => r.postId)))
    if (hasAttachments) {
      if (ids.length === 0) {
        if (format === 'markdown' || format === 'md' || format === 'text') {
          setHeader(event, 'Content-Type', 'text/markdown; charset=utf-8')
          return formatAsMarkdown([])
        }
        return { items: [], total: 0, hasMore: false }
      }
      conditions.push(inArray(feedPosts.id, ids))
    } else if (ids.length > 0) {
      conditions.push(notInArray(feedPosts.id, ids))
    }
  }

  if (search) {
    const pattern = `%${search}%`
    const matchedAttachments = await db
      .select({ postId: feedAttachments.postId })
      .from(feedAttachments)
      .where(
        or(
          like(feedAttachments.originalName, pattern),
          like(feedAttachments.transcript, pattern)
        )
      )

    const matchedPostIds = Array.from(new Set(matchedAttachments.map((row) => row.postId)))
    const searchCondition = matchedPostIds.length > 0
      ? or(
          like(feedPosts.content, pattern),
          like(feedPosts.userComment, pattern),
          like(feedPosts.aiInsight, pattern),
          like(feedPosts.authorName, pattern),
          like(feedPosts.authorHandle, pattern),
          inArray(feedPosts.id, matchedPostIds)
        )
      : or(
          like(feedPosts.content, pattern),
          like(feedPosts.userComment, pattern),
          like(feedPosts.aiInsight, pattern),
          like(feedPosts.authorName, pattern),
          like(feedPosts.authorHandle, pattern)
        )

    if (searchCondition) conditions.push(searchCondition)
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined

  const [rows, countRows] = await Promise.all([
    db
      .select()
      .from(feedPosts)
      .where(whereClause)
      .orderBy(desc(feedPosts.isPinned), desc(feedPosts.publishedAt), desc(feedPosts.createdAt))
      .limit(limit)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)` })
      .from(feedPosts)
      .where(whereClause)
  ])

  const total = Number(countRows[0]?.count ?? 0)

  if (rows.length === 0) {
    if (format === 'markdown' || format === 'md' || format === 'text') {
      setHeader(event, 'Content-Type', 'text/markdown; charset=utf-8')
      return formatAsMarkdown([])
    }
    return { items: [], total, hasMore: false }
  }

  const postIds = rows.map((row) => row.id)
  const attachments = await db
    .select()
    .from(feedAttachments)
    .where(inArray(feedAttachments.postId, postIds))
    .orderBy(asc(feedAttachments.sortOrder), asc(feedAttachments.createdAt))

  const attachmentsByPost = new Map<string, typeof attachments>()
  for (const att of attachments) {
    const list = attachmentsByPost.get(att.postId) ?? []
    list.push(att)
    attachmentsByPost.set(att.postId, list)
  }

  const items = rows.map((row) => serializeFeedPost(row, attachmentsByPost.get(row.id) ?? []))

  if (format === 'markdown' || format === 'md' || format === 'text') {
    setHeader(event, 'Content-Type', 'text/markdown; charset=utf-8')
    return formatAsMarkdown(items)
  }

  return {
    items,
    total,
    hasMore: offset + rows.length < total
  }
})
