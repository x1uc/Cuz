import { sql } from 'drizzle-orm'
import { blob, index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export type FeedAttachmentKind = 'image' | 'video' | 'audio' | 'document' | 'other'
export type FeedStorageDriver = 'sqlite' | 'local' | 's3' | 'url'

export const feedPosts = sqliteTable(
  'feed_posts',
  {
    id: text('id').primaryKey(),
    content: text('content').notNull(),
    userComment: text('user_comment'),
    source: text('source').notNull().default('web'),
    sourceRef: text('source_ref').unique(),
    sourceUrl: text('source_url'),
    authorName: text('author_name'),
    authorHandle: text('author_handle'),
    authorAvatar: text('author_avatar'),
    isPinned: integer('is_pinned', { mode: 'boolean' }).notNull().default(false),
    isArchived: integer('is_archived', { mode: 'boolean' }).notNull().default(false),
    aiInsight: text('ai_insight'),
    aiInsightModel: text('ai_insight_model'),
    aiInsightAt: integer('ai_insight_at', { mode: 'timestamp_ms' }),
    metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown> | null>(),
    publishedAt: integer('published_at', { mode: 'timestamp_ms' }).notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull()
  },
  (table) => [
    index('idx_feed_posts_timeline').on(table.isArchived, table.isPinned, table.publishedAt)
  ]
)

export const feedAttachments = sqliteTable(
  'feed_attachments',
  {
    id: text('id').primaryKey(),
    postId: text('post_id')
      .notNull()
      .references(() => feedPosts.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<FeedAttachmentKind>().notNull(),
    storageDriver: text('storage_driver').$type<FeedStorageDriver>().notNull().default('sqlite'),
    storageKey: text('storage_key'),
    originalName: text('original_name').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    width: integer('width'),
    height: integer('height'),
    durationMs: integer('duration_ms'),
    transcript: text('transcript'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .default(sql`(unixepoch('now') * 1000)`)
  },
  (table) => [
    index('idx_feed_attachments_post').on(table.postId, table.sortOrder)
  ]
)

export const feedAttachmentBlobs = sqliteTable('feed_attachment_blobs', {
  attachmentId: text('attachment_id')
    .primaryKey()
    .references(() => feedAttachments.id, { onDelete: 'cascade' }),
  data: blob('data', { mode: 'buffer' }).notNull(),
  originalData: blob('original_data', { mode: 'buffer' }),
  originalFilename: text('original_filename'),
  sha256: text('sha256')
})

export type FeedPostRow = typeof feedPosts.$inferSelect
export type FeedAttachmentRow = typeof feedAttachments.$inferSelect
