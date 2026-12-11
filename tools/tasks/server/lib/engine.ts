import { randomBytes } from 'node:crypto'
import { and, asc, eq, inArray, isNull, lte } from 'drizzle-orm'
import type { LibSQLDatabase } from 'drizzle-orm/libsql'
import * as tasksSchema from '../db/schema'
import { tasksItems, tasksTemplates, type TaskItemRow, type TaskStatus, type TaskTemplateRow } from '../db/schema'

export type TasksDb = LibSQLDatabase<typeof tasksSchema>

export const WEEKDAY_LABELS: Record<number, string> = {
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
  7: '周日'
}

export function generateTaskId(prefix: 'tpl' | 'tsk'): string {
  return `${prefix}_${randomBytes(9).toString('base64url')}`
}

export function getConfiguredTimeZone(): string {
  return process.env.WORKBENCH_TIMEZONE?.trim() || 'Asia/Shanghai'
}

export function getTodayDateStr(now: Date = new Date()): string {
  const tz = getConfiguredTimeZone()
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(now)

  const y = parts.find((p) => p.type === 'year')?.value ?? '2026'
  const m = parts.find((p) => p.type === 'month')?.value ?? '01'
  const d = parts.find((p) => p.type === 'day')?.value ?? '01'
  return `${y}-${m}-${d}`
}

export function isValidDateStr(dateStr: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim())
  if (!match) return false
  const y = Number(match[1])
  const m = Number(match[2])
  const d = Number(match[3])
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

export function normalizeRemindTime(input: string): string | null {
  const match = /^(\d{1,2}):(\d{1,2})$/.exec(input.trim())
  if (!match) return null
  const h = Number(match[1])
  const m = Number(match[2])
  if (h < 0 || h > 23 || m < 0 || m > 59) return null
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

export function getIsoWeekday(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number)
  const day = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay()
  return day === 0 ? 7 : day
}

/**
 * Compute exact UTC Date corresponding to local `dateStr` ("YYYY-MM-DD") + `remindTime` ("HH:mm")
 * in the configured IANA timezone (default Asia/Shanghai).
 */
export function computeRemindAtDate(dateStr: string, remindTime: string): Date {
  const tz = getConfiguredTimeZone()
  const [y, m, d] = dateStr.split('-').map(Number)
  const [hh, mm] = remindTime.split(':').map(Number)

  // Start with a UTC guess equal to the wall-clock components, then adjust by the timezone offset at that instant.
  const guessUtcMs = Date.UTC(y!, m! - 1, d!, hh!, mm!, 0, 0)
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  })

  const wallAtGuess = fmt.formatToParts(new Date(guessUtcMs))
  const wy = Number(wallAtGuess.find((p) => p.type === 'year')?.value)
  const wm = Number(wallAtGuess.find((p) => p.type === 'month')?.value)
  const wd = Number(wallAtGuess.find((p) => p.type === 'day')?.value)
  const wh = Number(wallAtGuess.find((p) => p.type === 'hour')?.value)
  const wmin = Number(wallAtGuess.find((p) => p.type === 'minute')?.value)
  const wsec = Number(wallAtGuess.find((p) => p.type === 'second')?.value)

  const renderedAsUtcMs = Date.UTC(wy, wm - 1, wd, wh, wmin, wsec, 0)
  const offsetMs = renderedAsUtcMs - guessUtcMs
  return new Date(guessUtcMs - offsetMs)
}

export interface SerializedTaskTemplate {
  id: string
  title: string
  notes: string | null
  weekday: number
  weekdayLabel: string
  remindTime: string
  isActive: boolean
  sortOrder: number
  createdAt: string
  updatedAt: string
}

export interface SerializedTaskItem {
  id: string
  taskDate: string
  weekday: number
  weekdayLabel: string
  templateId: string | null
  isFromTemplate: boolean
  title: string
  notes: string | null
  remindTime: string
  remindAt: string
  status: TaskStatus
  remindedAt: string | null
  completedAt: string | null
  createdAt: string
  updatedAt: string
}

export function serializeTemplate(row: TaskTemplateRow): SerializedTaskTemplate {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes ?? null,
    weekday: row.weekday,
    weekdayLabel: WEEKDAY_LABELS[row.weekday] ?? `周${row.weekday}`,
    remindTime: row.remindTime,
    isActive: row.isActive,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}

export function serializeTaskItem(row: TaskItemRow): SerializedTaskItem {
  const weekday = getIsoWeekday(row.taskDate)
  return {
    id: row.id,
    taskDate: row.taskDate,
    weekday,
    weekdayLabel: WEEKDAY_LABELS[weekday] ?? `周${weekday}`,
    templateId: row.templateId ?? null,
    isFromTemplate: Boolean(row.templateId),
    title: row.title,
    notes: row.notes ?? null,
    remindTime: row.remindTime,
    remindAt: row.remindAt.toISOString(),
    status: row.status,
    remindedAt: row.remindedAt ? row.remindedAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}

/**
 * Materialize active weekly templates on matching dates from their local creation day onward.
 * Safe to call repeatedly; existing rows (including completed/cancelled ones) are never overwritten.
 */
export async function ensureDateMaterialized(db: TasksDb, dateStr: string): Promise<void> {
  const weekday = getIsoWeekday(dateStr)
  const activeTemplates = await db
    .select()
    .from(tasksTemplates)
    .where(and(eq(tasksTemplates.weekday, weekday), eq(tasksTemplates.isActive, true)))
    .orderBy(asc(tasksTemplates.remindTime), asc(tasksTemplates.sortOrder))

  if (activeTemplates.length === 0) return

  const now = new Date()
  for (const tpl of activeTemplates) {
    if (dateStr < getTodayDateStr(tpl.createdAt)) continue

    await db
      .insert(tasksItems)
      .values({
        id: generateTaskId('tsk'),
        taskDate: dateStr,
        templateId: tpl.id,
        title: tpl.title,
        notes: tpl.notes,
        remindTime: tpl.remindTime,
        remindAt: computeRemindAtDate(dateStr, tpl.remindTime),
        status: 'pending',
        remindedAt: null,
        completedAt: null,
        createdAt: now,
        updatedAt: now
      })
      .onConflictDoNothing({
        target: [tasksItems.templateId, tasksItems.taskDate]
      })
  }
}

export async function listTasksForDate(db: TasksDb, dateStr: string): Promise<SerializedTaskItem[]> {
  await ensureDateMaterialized(db, dateStr)
  const rows = await db
    .select()
    .from(tasksItems)
    .where(eq(tasksItems.taskDate, dateStr))
    .orderBy(asc(tasksItems.remindTime), asc(tasksItems.createdAt))

  return rows.map(serializeTaskItem)
}

export async function createAdhocTask(
  db: TasksDb,
  input: {
    taskDate: string
    title: string
    remindTime: string
    notes?: string | null
  }
): Promise<SerializedTaskItem> {
  const now = new Date()
  const row = {
    id: generateTaskId('tsk'),
    taskDate: input.taskDate,
    templateId: null,
    title: input.title.trim(),
    notes: input.notes?.trim() || null,
    remindTime: input.remindTime,
    remindAt: computeRemindAtDate(input.taskDate, input.remindTime),
    status: 'pending' as TaskStatus,
    remindedAt: null,
    completedAt: null,
    createdAt: now,
    updatedAt: now
  }

  await db.insert(tasksItems).values(row)
  return serializeTaskItem(row)
}

export async function updateTaskItem(
  db: TasksDb,
  id: string,
  patch: {
    title?: string
    notes?: string | null
    taskDate?: string
    remindTime?: string
    status?: TaskStatus
    remindedAt?: Date | null
  }
): Promise<SerializedTaskItem | null> {
  const existingRows = await db.select().from(tasksItems).where(eq(tasksItems.id, id)).limit(1)
  const existing = existingRows[0]
  if (!existing) return null

  const now = new Date()
  const nextDate = patch.taskDate ?? existing.taskDate
  const nextTime = patch.remindTime ?? existing.remindTime

  const updates: Partial<typeof tasksItems.$inferInsert> = {
    updatedAt: now
  }

  if (patch.title !== undefined) updates.title = patch.title.trim()
  if (patch.notes !== undefined) updates.notes = patch.notes?.trim() || null
  if (patch.taskDate !== undefined || patch.remindTime !== undefined) {
    updates.taskDate = nextDate
    updates.remindTime = nextTime
    updates.remindAt = computeRemindAtDate(nextDate, nextTime)
    // If reminder time is moved into the future, allow reminding again
    if (updates.remindAt.getTime() > now.getTime()) {
      updates.remindedAt = null
    }
  }
  if (patch.status !== undefined) {
    updates.status = patch.status
    updates.completedAt = patch.status === 'done' ? now : null
  }
  if (patch.remindedAt !== undefined) {
    updates.remindedAt = patch.remindedAt
  }

  await db.update(tasksItems).set(updates).where(eq(tasksItems.id, id))
  const updatedRows = await db.select().from(tasksItems).where(eq(tasksItems.id, id)).limit(1)
  return updatedRows[0] ? serializeTaskItem(updatedRows[0]) : null
}

export async function getDueReminders(
  db: TasksDb,
  options: {
    now?: Date
    onlyToday?: boolean
    markAsReminded?: boolean
  } = {}
): Promise<{
  checkedAt: string
  today: string
  markedAsReminded: boolean
  items: SerializedTaskItem[]
}> {
  const now = options.now ?? new Date()
  const today = getTodayDateStr(now)
  const onlyToday = options.onlyToday ?? true
  const markAsReminded = options.markAsReminded ?? true

  // Always materialize today's weekly templates first even if UI was never opened today
  await ensureDateMaterialized(db, today)

  const conditions = [
    eq(tasksItems.status, 'pending'),
    isNull(tasksItems.remindedAt),
    lte(tasksItems.remindAt, now)
  ]
  if (onlyToday) {
    conditions.push(eq(tasksItems.taskDate, today))
  }

  const dueRows = await db
    .select()
    .from(tasksItems)
    .where(and(...conditions))
    .orderBy(asc(tasksItems.taskDate), asc(tasksItems.remindAt))

  if (markAsReminded && dueRows.length > 0) {
    const ids = dueRows.map((r) => r.id)
    await db
      .update(tasksItems)
      .set({ remindedAt: now, updatedAt: now })
      .where(inArray(tasksItems.id, ids))

    for (const row of dueRows) {
      row.remindedAt = now
      row.updatedAt = now
    }
  }

  return {
    checkedAt: now.toISOString(),
    today,
    markedAsReminded: markAsReminded,
    items: dueRows.map(serializeTaskItem)
  }
}

export async function listTemplates(db: TasksDb, weekday?: number): Promise<SerializedTaskTemplate[]> {
  const rows = weekday
    ? await db
        .select()
        .from(tasksTemplates)
        .where(eq(tasksTemplates.weekday, weekday))
        .orderBy(asc(tasksTemplates.remindTime), asc(tasksTemplates.sortOrder), asc(tasksTemplates.createdAt))
    : await db
        .select()
        .from(tasksTemplates)
        .orderBy(asc(tasksTemplates.weekday), asc(tasksTemplates.remindTime), asc(tasksTemplates.sortOrder))

  return rows.map(serializeTemplate)
}

export async function createTemplates(
  db: TasksDb,
  input: {
    weekdays: number[]
    title: string
    remindTime: string
    notes?: string | null
  }
): Promise<SerializedTaskTemplate[]> {
  const now = new Date()
  const uniqueDays = Array.from(new Set(input.weekdays)).sort((a, b) => a - b)
  const created: SerializedTaskTemplate[] = []

  for (const weekday of uniqueDays) {
    const row = {
      id: generateTaskId('tpl'),
      title: input.title.trim(),
      notes: input.notes?.trim() || null,
      weekday,
      remindTime: input.remindTime,
      isActive: true,
      sortOrder: 0,
      createdAt: now,
      updatedAt: now
    }
    await db.insert(tasksTemplates).values(row)
    created.push(serializeTemplate(row))
  }

  // If any created template matches today's weekday, materialize immediately so it shows up today
  const today = getTodayDateStr(now)
  if (uniqueDays.includes(getIsoWeekday(today))) {
    await ensureDateMaterialized(db, today)
  }

  return created
}

export async function updateTemplate(
  db: TasksDb,
  id: string,
  patch: {
    title?: string
    notes?: string | null
    weekday?: number
    remindTime?: string
    isActive?: boolean
  }
): Promise<SerializedTaskTemplate | null> {
  const existingRows = await db.select().from(tasksTemplates).where(eq(tasksTemplates.id, id)).limit(1)
  const existing = existingRows[0]
  if (!existing) return null

  const now = new Date()
  const nextTitle = patch.title !== undefined ? patch.title.trim() : existing.title
  const nextNotes = patch.notes !== undefined ? (patch.notes?.trim() || null) : existing.notes
  const nextWeekday = patch.weekday ?? existing.weekday
  const nextTime = patch.remindTime ?? existing.remindTime
  const nextActive = patch.isActive ?? existing.isActive

  await db
    .update(tasksTemplates)
    .set({
      title: nextTitle,
      notes: nextNotes,
      weekday: nextWeekday,
      remindTime: nextTime,
      isActive: nextActive,
      updatedAt: now
    })
    .where(eq(tasksTemplates.id, id))

  // Keep today's untouched pending instance in sync when editing today's template
  const today = getTodayDateStr(now)
  const todayWeekday = getIsoWeekday(today)
  if (existing.weekday === todayWeekday) {
    if (!nextActive || nextWeekday !== todayWeekday) {
      await db
        .delete(tasksItems)
        .where(
          and(
            eq(tasksItems.templateId, id),
            eq(tasksItems.taskDate, today),
            eq(tasksItems.status, 'pending'),
            isNull(tasksItems.remindedAt)
          )
        )
    } else {
      await db
        .update(tasksItems)
        .set({
          title: nextTitle,
          notes: nextNotes,
          remindTime: nextTime,
          remindAt: computeRemindAtDate(today, nextTime),
          updatedAt: now
        })
        .where(
          and(
            eq(tasksItems.templateId, id),
            eq(tasksItems.taskDate, today),
            eq(tasksItems.status, 'pending')
          )
        )
    }
  }
  if (nextActive && nextWeekday === todayWeekday) {
    await ensureDateMaterialized(db, today)
  }

  const updatedRows = await db.select().from(tasksTemplates).where(eq(tasksTemplates.id, id)).limit(1)
  return updatedRows[0] ? serializeTemplate(updatedRows[0]) : null
}

export async function deleteTemplate(db: TasksDb, id: string): Promise<boolean> {
  const existing = await db.select().from(tasksTemplates).where(eq(tasksTemplates.id, id)).limit(1)
  if (!existing[0]) return false

  const today = getTodayDateStr()
  // Clean up today's untouched pending instance before deleting template (completed history stays preserved via ON DELETE SET NULL)
  await db
    .delete(tasksItems)
    .where(
      and(
        eq(tasksItems.templateId, id),
        eq(tasksItems.taskDate, today),
        eq(tasksItems.status, 'pending'),
        isNull(tasksItems.remindedAt)
      )
    )

  await db.delete(tasksTemplates).where(eq(tasksTemplates.id, id))
  return true
}
