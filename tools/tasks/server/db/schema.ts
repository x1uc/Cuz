import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

export type TaskStatus = 'pending' | 'done' | 'cancelled'

export const tasksTemplates = sqliteTable(
  'tasks_templates',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    notes: text('notes'),
    /** ISO weekday: 1 = Monday ... 7 = Sunday */
    weekday: integer('weekday').notNull(),
    /** Local time in HH:mm (24h), e.g. "09:00" */
    remindTime: text('remind_time').notNull(),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull()
  },
  (table) => [
    index('idx_tasks_templates_weekday').on(table.weekday, table.isActive, table.remindTime)
  ]
)

export const tasksItems = sqliteTable(
  'tasks_items',
  {
    id: text('id').primaryKey(),
    /** Local date in YYYY-MM-DD, e.g. "2026-11-30" */
    taskDate: text('task_date').notNull(),
    /** Non-null when materialized from a weekly template; null for ad-hoc tasks */
    templateId: text('template_id').references(() => tasksTemplates.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    notes: text('notes'),
    /** Local time in HH:mm (24h) */
    remindTime: text('remind_time').notNull(),
    /** Exact reminder timestamp (ms) computed from taskDate + remindTime in local timezone */
    remindAt: integer('remind_at', { mode: 'timestamp_ms' }).notNull(),
    status: text('status').$type<TaskStatus>().notNull().default('pending'),
    remindedAt: integer('reminded_at', { mode: 'timestamp_ms' }),
    completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull()
  },
  (table) => [
    uniqueIndex('uq_tasks_items_template_date').on(table.templateId, table.taskDate),
    index('idx_tasks_items_date').on(table.taskDate, table.remindTime),
    index('idx_tasks_items_due').on(table.status, table.remindedAt, table.remindAt)
  ]
)

export type TaskTemplateRow = typeof tasksTemplates.$inferSelect
export type TaskItemRow = typeof tasksItems.$inferSelect
