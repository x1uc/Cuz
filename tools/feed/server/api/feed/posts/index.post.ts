import { asc, eq } from 'drizzle-orm'
import * as feedSchema from '../../../db/schema'
import { feedAttachmentBlobs, feedAttachments, feedPosts } from '../../../db/schema'
import {
  classifyFeedAttachmentKind,
  generateFeedId,
  hashBufferSha256,
  normalizeAuthorHandle,
  resolveAuthorAvatar,
  resolveFeedMimeType,
  serializeFeedPost
} from '../../../lib/media'

const MAX_FILE_BYTES = Number(process.env.MAX_ATTACHMENT_BYTES || 100 * 1024 * 1024)

interface IncomingFile {
  filename: string
  mimeType: string
  data: Buffer
  transcript?: string | null
}

function parseTimestamp(value: unknown, fallback: Date): Date {
  if (!value) return fallback
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value)
  if (typeof value === 'string' && value.trim()) {
    const asNum = Number(value)
    if (Number.isFinite(asNum)) return new Date(asNum)
    const parsed = new Date(value)
    if (!Number.isNaN(parsed.getTime())) return parsed
  }
  return fallback
}

export default defineEventHandler(async (event) => {
  await ensureSqlitePragmas()
  const db = useSqliteDb(feedSchema)

  const contentType = getHeader(event, 'content-type') || ''
  let content = ''
  let source = 'web'
  let sourceRef: string | null = null
  let sourceUrl: string | null = null
  let authorName: string | null = null
  let authorHandle: string | null = null
  let authorAvatarInput: string | null = null
  let aiInsight: string | null = null
  let aiInsightModel: string | null = null
  let aiInsightAtInput: unknown = null
  let metadata: Record<string, unknown> | null = null
  let publishedAtInput: unknown = null
  const files: IncomingFile[] = []

  if (contentType.includes('multipart/form-data')) {
    const parts = await readMultipartFormData(event)
    if (!parts) {
      throw createError({ statusCode: 400, statusMessage: '表单数据为空' })
    }

    for (const part of parts) {
      if (part.filename) {
        if (part.data.byteLength === 0) continue
        if (part.name === 'authorAvatar' || part.name === 'author_avatar') {
          const avatarMime = resolveFeedMimeType(part.filename, part.type)
          if (avatarMime.startsWith('image/') && part.data.byteLength <= 512 * 1024) {
            authorAvatarInput = `data:${avatarMime};base64,${part.data.toString('base64')}`
          }
          continue
        }
        if (part.data.byteLength > MAX_FILE_BYTES) {
          throw createError({
            statusCode: 413,
            statusMessage: `文件「${part.filename}」超出单个文件大小限制`
          })
        }
        files.push({
          filename: part.filename,
          mimeType: resolveFeedMimeType(part.filename, part.type),
          data: part.data
        })
      } else if (part.name) {
        const value = part.data.toString('utf8')
        if (part.name === 'content') content = value
        else if (part.name === 'source' && value.trim()) source = value.trim()
        else if ((part.name === 'sourceRef' || part.name === 'source_ref') && value.trim()) sourceRef = value.trim()
        else if ((part.name === 'sourceUrl' || part.name === 'source_url') && value.trim()) sourceUrl = value.trim()
        else if ((part.name === 'authorName' || part.name === 'author_name') && value.trim()) authorName = value.trim()
        else if ((part.name === 'authorHandle' || part.name === 'author_handle') && value.trim()) authorHandle = value.trim()
        else if ((part.name === 'authorAvatar' || part.name === 'author_avatar') && value.trim()) authorAvatarInput = value.trim()
        else if (part.name === 'aiInsight' || part.name === 'ai_insight') aiInsight = value.trim() || null
        else if (part.name === 'aiInsightModel' || part.name === 'ai_insight_model') aiInsightModel = value.trim() || null
        else if (part.name === 'aiInsightAt' || part.name === 'ai_insight_at') aiInsightAtInput = value
        else if (part.name === 'publishedAt' || part.name === 'published_at') publishedAtInput = value
        else if (part.name === 'metadata' && value.trim()) {
          try {
            metadata = JSON.parse(value)
          } catch {
            metadata = null
          }
        }
      }
    }
  } else {
    const body = await readBody<Record<string, unknown>>(event)
    if (!body || typeof body !== 'object') {
      throw createError({ statusCode: 400, statusMessage: '请求体格式错误' })
    }
    content = typeof body.content === 'string' ? body.content : ''
    if (typeof body.source === 'string' && body.source.trim()) source = body.source.trim()
    const refVal = body.sourceRef ?? body.source_ref
    if (typeof refVal === 'string' && refVal.trim()) sourceRef = refVal.trim()
    const urlVal = body.sourceUrl ?? body.source_url
    if (typeof urlVal === 'string' && urlVal.trim()) sourceUrl = urlVal.trim()
    const authorNameVal = body.authorName ?? body.author_name
    if (typeof authorNameVal === 'string' && authorNameVal.trim()) authorName = authorNameVal.trim()
    const authorHandleVal = body.authorHandle ?? body.author_handle
    if (typeof authorHandleVal === 'string' && authorHandleVal.trim()) authorHandle = authorHandleVal.trim()
    const authorAvatarVal = body.authorAvatar ?? body.author_avatar
    if (typeof authorAvatarVal === 'string' && authorAvatarVal.trim()) authorAvatarInput = authorAvatarVal.trim()
    const insightVal = body.aiInsight ?? body.ai_insight
    if (typeof insightVal === 'string' && insightVal.trim()) aiInsight = insightVal.trim()
    const insightModelVal = body.aiInsightModel ?? body.ai_insight_model
    if (typeof insightModelVal === 'string' && insightModelVal.trim()) aiInsightModel = insightModelVal.trim()
    aiInsightAtInput = body.aiInsightAt ?? body.ai_insight_at ?? null
    publishedAtInput = body.publishedAt ?? body.published_at ?? null
    if (body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)) {
      metadata = body.metadata as Record<string, unknown>
    }
  }

  content = content.trim()
  if (!content && files.length === 0) {
    throw createError({
      statusCode: 400,
      statusMessage: '请输入正文内容，或至少上传一个附件'
    })
  }

  if (sourceRef) {
    const existing = await db
      .select()
      .from(feedPosts)
      .where(eq(feedPosts.sourceRef, sourceRef))
      .limit(1)

    if (existing[0]) {
      const existingAtts = await db
        .select()
        .from(feedAttachments)
        .where(eq(feedAttachments.postId, existing[0].id))
        .orderBy(asc(feedAttachments.sortOrder))

      return {
        item: serializeFeedPost(existing[0], existingAtts),
        deduplicated: true
      }
    }
  }

  const now = new Date()
  const publishedAt = parseTimestamp(publishedAtInput, now)
  const aiInsightAt = aiInsight ? parseTimestamp(aiInsightAtInput, now) : null
  const authorAvatar = await resolveAuthorAvatar(authorAvatarInput)
  const normalizedHandle = normalizeAuthorHandle(authorHandle)
  const postId = generateFeedId('post')

  const createdPost = {
    id: postId,
    userComment: null,
    content,
    source,
    sourceRef,
    sourceUrl,
    authorName,
    authorHandle: normalizedHandle,
    authorAvatar,
    isPinned: false,
    isArchived: false,
    aiInsight,
    aiInsightModel,
    aiInsightAt,
    metadata,
    publishedAt,
    createdAt: now,
    updatedAt: now
  }

  await db.insert(feedPosts).values(createdPost)

  const insertedAttachments = []

  for (let i = 0; i < files.length; i += 1) {
    const file = files[i]!
    const attachmentId = generateFeedId('att')
    const attRow = {
      id: attachmentId,
      postId,
      kind: classifyFeedAttachmentKind(file.mimeType, file.filename),
      storageDriver: 'sqlite' as const,
      storageKey: null,
      originalName: file.filename,
      mimeType: file.mimeType,
      sizeBytes: file.data.byteLength,
      width: null,
      height: null,
      durationMs: null,
      transcript: file.transcript ?? null,
      sortOrder: i,
      createdAt: now
    }

    await db.insert(feedAttachments).values(attRow)
    await db.insert(feedAttachmentBlobs).values({
      attachmentId,
      data: file.data,
      sha256: hashBufferSha256(file.data)
    })

    insertedAttachments.push(attRow)
  }

  setResponseStatus(event, 201)
  return {
    item: serializeFeedPost(createdPost, insertedAttachments),
    deduplicated: false
  }
})
