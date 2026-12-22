import { createHash, randomBytes } from 'node:crypto'
import { and, asc, eq, inArray } from 'drizzle-orm'
import type { LibSQLDatabase } from 'drizzle-orm/libsql'
import * as boardSchema from '../db/schema'
import {
  boardAttachmentBlobs,
  boardAttachments,
  boardItems,
  type BoardAttachmentRow,
  type BoardItemRow,
  type BoardPriority,
  type BoardStatus
} from '../db/schema'

export type BoardDb = LibSQLDatabase<typeof boardSchema>

export const BOARD_STATUSES = ['todo', 'done'] as const

export const BOARD_STATUS_LABELS: Record<BoardStatus, string> = {
  todo: '未完成',
  done: '已完成'
}

export const BOARD_PRIORITIES = ['xhigh', 'high', 'medium', 'low'] as const

export const BOARD_PRIORITY_LABELS: Record<BoardPriority, string> = {
  xhigh: '极高',
  high: '高',
  medium: '中',
  low: '低'
}

export const BOARD_PRIORITY_RANK: Record<BoardPriority, number> = {
  xhigh: 0,
  high: 1,
  medium: 2,
  low: 3
}

export const MAX_BOARD_ATTACHMENTS = 8
export const MAX_BOARD_ATTACHMENT_BYTES = 20 * 1024 * 1024

const STATUS_RANK: Record<BoardStatus, number> = {
  todo: 0,
  done: 1
}

export class BoardValidationError extends Error {
  readonly statusCode: number

  constructor(message: string, statusCode = 400) {
    super(message)
    this.name = 'BoardValidationError'
    this.statusCode = statusCode
  }
}

export interface SerializedBoardAttachment {
  id: string
  itemId: string
  originalName: string
  mimeType: string
  sizeBytes: number
  sortOrder: number
  url: string
  createdAt: string
}

export interface SerializedBoardItem {
  id: string
  title: string
  project: string | null
  notes: string | null
  status: BoardStatus
  priority: BoardPriority
  isArchived: boolean
  sortOrder: number
  completedAt: string | null
  createdAt: string
  updatedAt: string
  attachments: SerializedBoardAttachment[]
}

export type BoardItem = SerializedBoardItem

export interface BoardCounts {
  todo: number
  done: number
  archived: number
}

export interface BoardAttachmentInputFile {
  filename: string
  data: Buffer
}

export interface BoardAttachmentBlobResult {
  id: string
  originalName: string
  mimeType: string
  sizeBytes: number
  data: Buffer
}

export function isValidBoardStatus(value: unknown): value is BoardStatus {
  return typeof value === 'string' && (BOARD_STATUSES as readonly string[]).includes(value)
}

export function isValidBoardPriority(value: unknown): value is BoardPriority {
  return typeof value === 'string' && (BOARD_PRIORITIES as readonly string[]).includes(value)
}

export function generateBoardId(): string {
  return `brd_${randomBytes(6).toString('hex')}`
}

export function generateBoardAttachmentId(): string {
  return `batt_${randomBytes(6).toString('hex')}`
}

export function detectBoardImageMime(
  data: Buffer
): 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | null {
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return 'image/png'
  }

  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg'
  }

  if (data.length >= 6) {
    const header = data.subarray(0, 6).toString('ascii')
    if (header === 'GIF87a' || header === 'GIF89a') {
      return 'image/gif'
    }
  }

  if (
    data.length >= 12 &&
    data.subarray(0, 4).toString('ascii') === 'RIFF' &&
    data.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp'
  }

  return null
}

function toBuffer(raw: unknown): Buffer {
  if (Buffer.isBuffer(raw)) return raw
  if (raw instanceof Uint8Array) return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
  if (raw instanceof ArrayBuffer) return Buffer.from(raw)
  throw new Error('Unexpected BLOB payload type from SQLite')
}

export function serializeBoardAttachment(row: BoardAttachmentRow): SerializedBoardAttachment {
  return {
    id: row.id,
    itemId: row.itemId,
    originalName: row.originalName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    sortOrder: row.sortOrder,
    url: `/api/board/attachments/${row.id}`,
    createdAt: row.createdAt.toISOString()
  }
}

export function serializeBoardItem(
  row: BoardItemRow,
  attachments: BoardAttachmentRow[] = []
): SerializedBoardItem {
  return {
    id: row.id,
    title: row.title,
    project: row.project ?? null,
    notes: row.notes ?? null,
    status: row.status,
    priority: row.priority,
    isArchived: Boolean(row.isArchived),
    sortOrder: row.sortOrder ?? 0,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    attachments: attachments.map(serializeBoardAttachment)
  }
}

function validateBoardImageFiles(
  files: BoardAttachmentInputFile[],
  existingCount = 0
): Array<{ filename: string; mimeType: string; data: Buffer; sha256: string }> {
  if (existingCount + files.length > MAX_BOARD_ATTACHMENTS) {
    throw new BoardValidationError(`每张卡片最多支持 ${MAX_BOARD_ATTACHMENTS} 张图片`, 400)
  }

  const validated: Array<{ filename: string; mimeType: string; data: Buffer; sha256: string }> = []
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i]!
    const filename = file.filename?.trim() || `image-${i + 1}.png`
    if (file.data.byteLength === 0) {
      throw new BoardValidationError(`图片「${filename}」内容为空`, 400)
    }
    if (file.data.byteLength > MAX_BOARD_ATTACHMENT_BYTES) {
      throw new BoardValidationError(`图片「${filename}」超出 20MB 大小限制`, 413)
    }
    const mimeType = detectBoardImageMime(file.data)
    if (!mimeType) {
      throw new BoardValidationError(
        `文件「${filename}」不是受支持的图片格式（仅支持 PNG / JPEG / GIF / WebP）`,
        400
      )
    }
    validated.push({
      filename,
      mimeType,
      data: file.data,
      sha256: createHash('sha256').update(file.data).digest('hex')
    })
  }
  return validated
}

function compareBoardRows(a: BoardItemRow, b: BoardItemRow): number {
  const rankDiff = (STATUS_RANK[a.status] ?? 0) - (STATUS_RANK[b.status] ?? 0)
  if (rankDiff !== 0) return rankDiff

  if (a.status === 'done') {
    const aDoneMs = (a.completedAt ?? a.updatedAt).getTime()
    const bDoneMs = (b.completedAt ?? b.updatedAt).getTime()
    if (bDoneMs !== aDoneMs) return bDoneMs - aDoneMs
    const updatedDiff = b.updatedAt.getTime() - a.updatedAt.getTime()
    if (updatedDiff !== 0) return updatedDiff
    return a.id.localeCompare(b.id)
  }

  const orderDiff = (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
  if (orderDiff !== 0) return orderDiff

  const priorityDiff =
    (BOARD_PRIORITY_RANK[a.priority] ?? BOARD_PRIORITY_RANK.medium) -
    (BOARD_PRIORITY_RANK[b.priority] ?? BOARD_PRIORITY_RANK.medium)
  if (priorityDiff !== 0) return priorityDiff

  const createdDiff = a.createdAt.getTime() - b.createdAt.getTime()
  if (createdDiff !== 0) return createdDiff

  return a.id.localeCompare(b.id)
}

async function fetchAttachmentsForItem(
  db: Pick<BoardDb, 'select'>,
  itemId: string
): Promise<BoardAttachmentRow[]> {
  return db
    .select()
    .from(boardAttachments)
    .where(eq(boardAttachments.itemId, itemId))
    .orderBy(asc(boardAttachments.sortOrder), asc(boardAttachments.createdAt))
}

export async function getBoardCounts(db: BoardDb): Promise<BoardCounts> {
  const rows = await db
    .select({ status: boardItems.status, isArchived: boardItems.isArchived })
    .from(boardItems)
  const counts: BoardCounts = { todo: 0, done: 0, archived: 0 }
  for (const row of rows) {
    if (row.isArchived) counts.archived += 1
    else if (row.status === 'done') counts.done += 1
    else counts.todo += 1
  }
  return counts
}

export async function listBoardProjects(db: BoardDb): Promise<string[]> {
  const rows = await db
    .select({ project: boardItems.project, updatedAt: boardItems.updatedAt })
    .from(boardItems)

  const latestByProject = new Map<string, number>()
  for (const row of rows) {
    const name = row.project?.trim()
    if (!name) continue
    const ts = row.updatedAt.getTime()
    const prev = latestByProject.get(name)
    if (prev === undefined || ts > prev) {
      latestByProject.set(name, ts)
    }
  }

  return Array.from(latestByProject.entries())
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1]
      return a[0].localeCompare(b[0])
    })
    .map(([name]) => name)
}

export async function listBoardItems(
  db: BoardDb,
  options: {
    status?: BoardStatus | BoardStatus[]
    priority?: BoardPriority | BoardPriority[]
    project?: string | string[]
    query?: string
    includeDone?: boolean
    includeArchived?: boolean
  } = {}
): Promise<SerializedBoardItem[]> {
  const includeDone = options.includeDone ?? true
  const includeArchived = options.includeArchived ?? false
  const trimmedQuery = options.query?.trim().toLowerCase() ?? ''

  const statusFilter =
    options.status === undefined
      ? null
      : new Set(Array.isArray(options.status) ? options.status : [options.status])
  const priorityFilter =
    options.priority === undefined
      ? null
      : new Set(Array.isArray(options.priority) ? options.priority : [options.priority])
  const projectList =
    options.project === undefined
      ? []
      : (Array.isArray(options.project) ? options.project : [options.project])
          .map((value) => value.trim())
          .filter(Boolean)
  const projectFilter = projectList.length > 0 ? new Set(projectList) : null

  const rows = includeArchived
    ? statusFilter && statusFilter.size === 1
      ? await db
          .select()
          .from(boardItems)
          .where(eq(boardItems.status, Array.from(statusFilter)[0]!))
      : await db.select().from(boardItems)
    : await db.select().from(boardItems).where(eq(boardItems.isArchived, false))

  const filtered = rows.filter((row) => {
    if (!includeArchived && row.isArchived) return false

    if (statusFilter) {
      if (!statusFilter.has(row.status)) return false
    } else if (!includeDone && row.status === 'done') {
      return false
    }

    if (priorityFilter && !priorityFilter.has(row.priority)) {
      return false
    }

    if (projectFilter) {
      const rowProject = row.project?.trim() ?? ''
      if (!rowProject || !projectFilter.has(rowProject)) return false
    }

    if (trimmedQuery) {
      const titleMatch = row.title.toLowerCase().includes(trimmedQuery)
      const projectMatch = (row.project ?? '').toLowerCase().includes(trimmedQuery)
      const notesMatch = (row.notes ?? '').toLowerCase().includes(trimmedQuery)
      if (!titleMatch && !projectMatch && !notesMatch) return false
    }
    return true
  })

  filtered.sort(compareBoardRows)
  if (filtered.length === 0) return []

  const itemIds = filtered.map((row) => row.id)
  const attRows = await db
    .select()
    .from(boardAttachments)
    .where(inArray(boardAttachments.itemId, itemIds))
    .orderBy(asc(boardAttachments.sortOrder), asc(boardAttachments.createdAt))

  const attsByItem = new Map<string, BoardAttachmentRow[]>()
  for (const att of attRows) {
    const list = attsByItem.get(att.itemId) ?? []
    list.push(att)
    attsByItem.set(att.itemId, list)
  }

  return filtered.map((row) => serializeBoardItem(row, attsByItem.get(row.id) ?? []))
}

export async function createBoardItem(
  db: BoardDb,
  input: {
    title: string
    project?: string | null
    notes?: string | null
    priority?: BoardPriority
    status?: BoardStatus
    files?: BoardAttachmentInputFile[]
  }
): Promise<SerializedBoardItem> {
  const title = input.title.trim()
  if (!title) {
    throw new BoardValidationError('任务标题不能为空', 400)
  }

  const priority = input.priority ?? 'medium'
  if (!isValidBoardPriority(priority)) {
    throw new BoardValidationError('无效的优先级值', 400)
  }

  const status = input.status ?? 'todo'
  if (!isValidBoardStatus(status)) {
    throw new BoardValidationError('无效的任务状态', 400)
  }

  // Validate images before touching the database so invalid uploads never leave orphaned cards
  const validatedFiles = input.files?.length ? validateBoardImageFiles(input.files, 0) : []

  const project = input.project?.trim() || null
  const notes = input.notes?.trim() || null
  const now = new Date()

  const { row, insertedAtts } = await db.transaction(async (tx) => {
    let newSortOrder = 0
    const rowsToReindex: Array<{ id: string; sortOrder: number }> = []

    if (status === 'todo') {
      const activeTodo = await tx
        .select()
        .from(boardItems)
        .where(and(eq(boardItems.isArchived, false), eq(boardItems.status, 'todo')))

      if (activeTodo.some((existingRow) => (existingRow.sortOrder ?? 0) > 0)) {
        const sortedExisting = [...activeTodo].sort(compareBoardRows)
        let insertAt = 0
        for (let i = 0; i < sortedExisting.length; i += 1) {
          if (BOARD_PRIORITY_RANK[sortedExisting[i]!.priority] <= BOARD_PRIORITY_RANK[priority]) {
            insertAt = i + 1
          }
        }

        newSortOrder = insertAt + 1
        for (let i = 0; i < sortedExisting.length; i += 1) {
          const targetOrder = i < insertAt ? i + 1 : i + 2
          const existingRow = sortedExisting[i]!
          if ((existingRow.sortOrder ?? 0) !== targetOrder) {
            rowsToReindex.push({ id: existingRow.id, sortOrder: targetOrder })
          }
        }
      }
    }

    const itemRow: BoardItemRow = {
      id: generateBoardId(),
      title,
      project,
      notes,
      status,
      priority,
      isArchived: false,
      sortOrder: newSortOrder,
      completedAt: status === 'done' ? now : null,
      createdAt: now,
      updatedAt: now
    }

    for (const reindex of rowsToReindex) {
      await tx
        .update(boardItems)
        .set({ sortOrder: reindex.sortOrder })
        .where(eq(boardItems.id, reindex.id))
    }

    await tx.insert(boardItems).values(itemRow)

    const attRows: BoardAttachmentRow[] = []
    for (let idx = 0; idx < validatedFiles.length; idx += 1) {
      const file = validatedFiles[idx]!
      const attRow: BoardAttachmentRow = {
        id: generateBoardAttachmentId(),
        itemId: itemRow.id,
        originalName: file.filename,
        mimeType: file.mimeType,
        sizeBytes: file.data.byteLength,
        sortOrder: idx,
        createdAt: now
      }
      await tx.insert(boardAttachments).values(attRow)
      await tx.insert(boardAttachmentBlobs).values({
        attachmentId: attRow.id,
        data: file.data,
        sha256: file.sha256
      })
      attRows.push(attRow)
    }

    return { row: itemRow, insertedAtts: attRows }
  })

  return serializeBoardItem(row, insertedAtts)
}

export async function updateBoardItem(
  db: BoardDb,
  id: string,
  patch: {
    title?: string
    project?: string | null
    notes?: string | null
    priority?: BoardPriority
    status?: BoardStatus
    isArchived?: boolean
  }
): Promise<SerializedBoardItem | null> {
  const existingRows = await db.select().from(boardItems).where(eq(boardItems.id, id)).limit(1)
  const existing = existingRows[0]
  if (!existing) return null

  const now = new Date()
  const updates: Partial<typeof boardItems.$inferInsert> = {
    updatedAt: now
  }

  if (patch.title !== undefined) {
    const trimmed = patch.title.trim()
    if (!trimmed) throw new BoardValidationError('任务标题不能为空', 400)
    updates.title = trimmed
  }

  if (patch.project !== undefined) {
    updates.project = patch.project?.trim() || null
  }

  if (patch.notes !== undefined) {
    updates.notes = patch.notes?.trim() || null
  }

  if (patch.priority !== undefined) {
    if (!isValidBoardPriority(patch.priority)) {
      throw new BoardValidationError('无效的优先级值', 400)
    }
    updates.priority = patch.priority
  }

  if (patch.status !== undefined) {
    if (!isValidBoardStatus(patch.status)) {
      throw new BoardValidationError('无效的任务状态', 400)
    }
    updates.status = patch.status
    if (patch.status === 'done') {
      updates.completedAt = existing.status === 'done' ? (existing.completedAt ?? now) : now
    } else {
      updates.completedAt = null
    }
  }

  if (patch.isArchived !== undefined) {
    updates.isArchived = patch.isArchived
  }

  const nextStatus = patch.status ?? existing.status
  const nextArchived = patch.isArchived ?? existing.isArchived
  const wasInactiveTodo = existing.isArchived || existing.status !== 'todo'
  if (wasInactiveTodo && !nextArchived && nextStatus === 'todo' && (existing.sortOrder ?? 0) === 0) {
    const activeTodo = await db
      .select({ id: boardItems.id, sortOrder: boardItems.sortOrder })
      .from(boardItems)
      .where(and(eq(boardItems.isArchived, false), eq(boardItems.status, 'todo')))

    const maxOrder = activeTodo.reduce((max, row) => Math.max(max, row.sortOrder ?? 0), 0)
    if (maxOrder > 0) {
      updates.sortOrder = maxOrder + 1
    }
  }

  await db.update(boardItems).set(updates).where(eq(boardItems.id, id))
  const [updatedRows, atts] = await Promise.all([
    db.select().from(boardItems).where(eq(boardItems.id, id)).limit(1),
    fetchAttachmentsForItem(db, id)
  ])
  return updatedRows[0] ? serializeBoardItem(updatedRows[0], atts) : null
}

export async function addBoardAttachments(
  db: BoardDb,
  itemId: string,
  files: BoardAttachmentInputFile[]
): Promise<{ item: SerializedBoardItem; attachments: SerializedBoardAttachment[] }> {
  const existingRows = await db.select().from(boardItems).where(eq(boardItems.id, itemId)).limit(1)
  const existingItem = existingRows[0]
  if (!existingItem) {
    throw new BoardValidationError('未找到对应看板任务', 404)
  }

  const existingAtts = await fetchAttachmentsForItem(db, itemId)
  const validatedFiles = validateBoardImageFiles(files, existingAtts.length)
  const baseSortOrder =
    existingAtts.length > 0 ? Math.max(...existingAtts.map((att) => att.sortOrder)) + 1 : 0
  const now = new Date()

  const newAttRows = await db.transaction(async (tx) => {
    const inserted: BoardAttachmentRow[] = []
    for (let idx = 0; idx < validatedFiles.length; idx += 1) {
      const file = validatedFiles[idx]!
      const attRow: BoardAttachmentRow = {
        id: generateBoardAttachmentId(),
        itemId,
        originalName: file.filename,
        mimeType: file.mimeType,
        sizeBytes: file.data.byteLength,
        sortOrder: baseSortOrder + idx,
        createdAt: now
      }
      await tx.insert(boardAttachments).values(attRow)
      await tx.insert(boardAttachmentBlobs).values({
        attachmentId: attRow.id,
        data: file.data,
        sha256: file.sha256
      })
      inserted.push(attRow)
    }

    await tx.update(boardItems).set({ updatedAt: now }).where(eq(boardItems.id, itemId))
    return inserted
  })

  const updatedRows = await db.select().from(boardItems).where(eq(boardItems.id, itemId)).limit(1)
  const allAtts = [...existingAtts, ...newAttRows]

  return {
    item: serializeBoardItem(updatedRows[0] ?? existingItem, allAtts),
    attachments: newAttRows.map(serializeBoardAttachment)
  }
}

export async function getBoardAttachmentBlob(
  db: BoardDb,
  attachmentId: string
): Promise<BoardAttachmentBlobResult | null> {
  const rows = await db
    .select({
      id: boardAttachments.id,
      originalName: boardAttachments.originalName,
      mimeType: boardAttachments.mimeType,
      sizeBytes: boardAttachments.sizeBytes,
      data: boardAttachmentBlobs.data
    })
    .from(boardAttachments)
    .innerJoin(boardAttachmentBlobs, eq(boardAttachmentBlobs.attachmentId, boardAttachments.id))
    .where(eq(boardAttachments.id, attachmentId))
    .limit(1)

  const row = rows[0]
  if (!row) return null

  return {
    id: row.id,
    originalName: row.originalName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    data: toBuffer(row.data)
  }
}

export async function archiveBoardItem(
  db: BoardDb,
  id: string
): Promise<SerializedBoardItem | null> {
  return updateBoardItem(db, id, { isArchived: true })
}

export async function reorderBoardItems(
  db: BoardDb,
  orderedIds: string[]
): Promise<SerializedBoardItem[]> {
  if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
    throw new BoardValidationError('请提供有效的排序列表', 400)
  }

  const cleanRequestedIds: string[] = []
  const seenRequested = new Set<string>()
  for (const rawId of orderedIds) {
    if (typeof rawId !== 'string' || !rawId.trim()) {
      throw new BoardValidationError('请提供有效的排序列表', 400)
    }
    const id = rawId.trim()
    if (!seenRequested.has(id)) {
      seenRequested.add(id)
      cleanRequestedIds.push(id)
    }
  }

  await db.transaction(async (tx) => {
    const activeTodo = await tx
      .select()
      .from(boardItems)
      .where(and(eq(boardItems.isArchived, false), eq(boardItems.status, 'todo')))

    if (activeTodo.length === 0) return

    const sortedActive = [...activeTodo].sort(compareBoardRows)
    const activeById = new Map(sortedActive.map((row) => [row.id, row]))

    const finalOrder: BoardItemRow[] = []
    const placedIds = new Set<string>()
    for (const id of cleanRequestedIds) {
      const row = activeById.get(id)
      if (row) {
        finalOrder.push(row)
        placedIds.add(id)
      }
    }
    for (const row of sortedActive) {
      if (!placedIds.has(row.id)) {
        finalOrder.push(row)
      }
    }

    for (let i = 0; i < finalOrder.length; i += 1) {
      const targetOrder = i + 1
      const row = finalOrder[i]!
      if ((row.sortOrder ?? 0) !== targetOrder) {
        await tx
          .update(boardItems)
          .set({ sortOrder: targetOrder })
          .where(eq(boardItems.id, row.id))
      }
    }
  })

  return listBoardItems(db, { status: 'todo', includeArchived: false })
}
