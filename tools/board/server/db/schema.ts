import { blob, index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export type BoardStatus = 'todo' | 'done'
export type BoardPriority = 'xhigh' | 'high' | 'medium' | 'low'

export const boardItems = sqliteTable(
  'board_items',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    project: text('project'),
    notes: text('notes'),
    status: text('status').$type<BoardStatus>().notNull().default('todo'),
    priority: text('priority').$type<BoardPriority>().notNull().default('medium'),
    isArchived: integer('is_archived', { mode: 'boolean' }).notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull()
  },
  (table) => [
    index('idx_board_items_status_order').on(table.status, table.sortOrder, table.createdAt)
  ]
)

export const boardAttachments = sqliteTable(
  'board_attachments',
  {
    id: text('id').primaryKey(),
    itemId: text('item_id')
      .notNull()
      .references(() => boardItems.id, { onDelete: 'cascade' }),
    originalName: text('original_name').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull()
  },
  (table) => [
    index('idx_board_attachments_item').on(table.itemId, table.sortOrder, table.createdAt)
  ]
)

export const boardAttachmentBlobs = sqliteTable('board_attachment_blobs', {
  attachmentId: text('attachment_id')
    .primaryKey()
    .references(() => boardAttachments.id, { onDelete: 'cascade' }),
  data: blob('data', { mode: 'buffer' }).notNull(),
  sha256: text('sha256')
})

export type BoardItemRow = typeof boardItems.$inferSelect
export type BoardAttachmentRow = typeof boardAttachments.$inferSelect
export type BoardAttachmentBlobRow = typeof boardAttachmentBlobs.$inferSelect
