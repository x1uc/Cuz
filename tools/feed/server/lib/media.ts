import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import type { FeedAttachmentKind, FeedAttachmentRow, FeedPostRow } from '../db/schema'

const MAX_INLINE_AVATAR_BYTES = 512 * 1024

const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  ogv: 'video/ogg',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/opus',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  md: 'text/markdown'
}

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg'])
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv'])
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'flac'])
const DOCUMENT_EXTS = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'txt', 'md'])

export function generateFeedId(prefix: string): string {
  return `${prefix}_${randomBytes(9).toString('base64url')}`
}

export function hashBufferSha256(data: Buffer | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

export function getFileExtension(filename: string): string {
  const idx = filename.lastIndexOf('.')
  if (idx === -1 || idx === filename.length - 1) return ''
  return filename.slice(idx + 1).toLowerCase()
}

export function resolveFeedMimeType(filename: string, provided?: string | null): string {
  const clean = provided?.split(';')[0]?.trim().toLowerCase()
  if (clean && clean !== 'application/octet-stream') {
    return clean
  }
  const ext = getFileExtension(filename)
  return EXT_TO_MIME[ext] || clean || 'application/octet-stream'
}

export function classifyFeedAttachmentKind(mimeType: string, filename: string): FeedAttachmentKind {
  const mime = mimeType.toLowerCase()
  const ext = getFileExtension(filename)

  if (mime.startsWith('image/') || IMAGE_EXTS.has(ext)) return 'image'
  if (mime.startsWith('video/') || VIDEO_EXTS.has(ext)) return 'video'
  if (mime.startsWith('audio/') || AUDIO_EXTS.has(ext)) return 'audio'
  if (
    mime === 'application/pdf'
    || mime.includes('word')
    || mime.includes('excel')
    || mime.includes('spreadsheet')
    || mime.includes('presentation')
    || mime.includes('powerpoint')
    || DOCUMENT_EXTS.has(ext)
  ) {
    return 'document'
  }
  return 'other'
}

export interface SerializedFeedAttachment {
  id: string
  kind: FeedAttachmentKind
  originalName: string
  mimeType: string
  sizeBytes: number
  width: number | null
  height: number | null
  durationMs: number | null
  transcript: string | null
  sortOrder: number
  url: string
  downloadUrl: string
}

export async function resolveAuthorAvatar(input?: string | null): Promise<string | null> {
  const raw = input?.trim()
  if (!raw) return null
  if (raw.startsWith('data:image/')) return raw
  if (raw.startsWith('/')) return raw

  if (/^https?:\/\//i.test(raw)) {
    try {
      const res = await fetch(raw, { signal: AbortSignal.timeout(4000) })
      if (res.ok) {
        const mime = (res.headers.get('content-type') || '').split(';')[0]?.trim().toLowerCase()
        if (mime && mime.startsWith('image/')) {
          const buf = Buffer.from(await res.arrayBuffer())
          if (buf.byteLength > 0 && buf.byteLength <= MAX_INLINE_AVATAR_BYTES) {
            return `data:${mime};base64,${buf.toString('base64')}`
          }
        }
      }
    } catch {
      // Fall back to keeping the original URL if unreachable from server
    }
    return raw
  }

  // Local file path on server
  if (existsSync(raw)) {
    try {
      const buf = readFileSync(raw)
      if (buf.byteLength > 0 && buf.byteLength <= MAX_INLINE_AVATAR_BYTES) {
        const mime = resolveFeedMimeType(raw)
        if (mime.startsWith('image/')) {
          return `data:${mime};base64,${buf.toString('base64')}`
        }
      }
    } catch {
      // Ignore unreadable local paths
    }
  }

  return raw
}

export function normalizeAuthorHandle(handle?: string | null): string | null {
  const raw = handle?.trim()
  if (!raw) return null
  return raw.startsWith('@') ? raw : `@${raw}`
}

export interface SerializedFeedPost {
  id: string
  content: string
  userComment: string | null
  source: string
  sourceRef: string | null
  sourceUrl: string | null
  authorName: string | null
  authorHandle: string | null
  authorAvatar: string | null
  isPinned: boolean
  aiInsight: string | null
  aiInsightModel: string | null
  aiInsightAt: string | null
  metadata: Record<string, unknown> | null
  publishedAt: string
  createdAt: string
  updatedAt: string
  attachments: SerializedFeedAttachment[]
}

export function serializeFeedAttachment(row: FeedAttachmentRow): SerializedFeedAttachment {
  const url = row.storageDriver === 'url' && row.storageKey
    ? row.storageKey
    : `/api/feed/media/${row.id}`
  const downloadUrl = row.storageDriver === 'url' && row.storageKey
    ? row.storageKey
    : `/api/feed/media/${row.id}?download=1`

  return {
    id: row.id,
    kind: row.kind,
    originalName: row.originalName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    width: row.width,
    height: row.height,
    durationMs: row.durationMs,
    transcript: row.transcript,
    sortOrder: row.sortOrder,
    url,
    downloadUrl
  }
}

export function serializeFeedPost(post: FeedPostRow, attachments: FeedAttachmentRow[]): SerializedFeedPost {
  return {
    id: post.id,
    content: post.content,
    userComment: post.userComment ?? null,
    source: post.source,
    sourceRef: post.sourceRef,
    sourceUrl: post.sourceUrl ?? null,
    authorName: post.authorName ?? null,
    authorHandle: post.authorHandle ?? null,
    authorAvatar: post.authorAvatar ?? null,
    isPinned: post.isPinned,
    aiInsight: post.aiInsight ?? null,
    aiInsightModel: post.aiInsightModel ?? null,
    aiInsightAt: post.aiInsightAt ? post.aiInsightAt.toISOString() : null,
    metadata: post.metadata ?? null,
    publishedAt: post.publishedAt.toISOString(),
    createdAt: post.createdAt.toISOString(),
    updatedAt: post.updatedAt.toISOString(),
    attachments: attachments
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map(serializeFeedAttachment)
  }
}
