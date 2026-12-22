import { mkdtempSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, setSystemTime, test } from 'bun:test'
import { ensureSqlitePragmas, getSqliteClient, resetSqliteClient, useSqliteDb } from '../../../../server/utils/sqlite'
import * as schema from '../db/schema'
import {
  addBoardAttachments,
  BOARD_PRIORITIES,
  BOARD_PRIORITY_LABELS,
  BOARD_PRIORITY_RANK,
  BOARD_STATUSES,
  BOARD_STATUS_LABELS,
  BoardValidationError,
  createBoardItem,
  deleteBoardAttachment,
  deleteBoardItem,
  detectBoardImageMime,
  getBoardAttachmentBlob,
  getBoardCounts,
  listBoardItems,
  MAX_BOARD_ATTACHMENT_BYTES,
  MAX_BOARD_ATTACHMENTS,
  updateBoardItem
} from './engine'

const PNG_SAMPLE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])
const JPEG_SAMPLE = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
const GIF_SAMPLE = Buffer.from('GIF89a\x01\x00\x01\x00', 'binary')
const WEBP_SAMPLE = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x12, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from('VP8 ', 'ascii')
])

async function applyMigrations(
  client: ReturnType<typeof getSqliteClient>,
  files: string[]
): Promise<void> {
  for (const migrationFile of files) {
    const migrationSql = await readFile(
      new URL(`../../migration_sql/${migrationFile}`, import.meta.url),
      'utf8'
    )
    for (const stmt of migrationSql.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)) {
      await client.execute(stmt)
    }
  }
}

async function withIsolatedBoardDb(
  fn: (
    db: ReturnType<typeof useSqliteDb<typeof schema>>,
    client: ReturnType<typeof getSqliteClient>
  ) => Promise<void>,
  migrations: string[] = ['0000_init.sql', '0001_add_attachments.sql', '0002_add_priority.sql']
): Promise<void> {
  const tempDir = mkdtempSync(join(tmpdir(), 'cuz-board-test-'))
  const dbPath = join(tempDir, 'board.db')
  const prevDbUrl = process.env.DATABASE_URL
  resetSqliteClient()
  process.env.DATABASE_URL = `file:${dbPath}`

  try {
    await ensureSqlitePragmas()
    const client = getSqliteClient()
    await applyMigrations(client, migrations)
    const db = useSqliteDb(schema)
    await fn(db, client)
  } finally {
    setSystemTime()
    resetSqliteClient()
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = prevDbUrl
    rmSync(tempDir, { recursive: true, force: true })
  }
}

test('constants and detectBoardImageMime match spec', () => {
  expect(BOARD_STATUSES).toEqual(['todo', 'done'])
  expect(BOARD_STATUS_LABELS).toEqual({
    todo: '未完成',
    done: '已完成'
  })
  expect(BOARD_PRIORITIES).toEqual(['xhigh', 'high', 'medium', 'low'])
  expect(BOARD_PRIORITY_LABELS).toEqual({
    xhigh: '极高',
    high: '高',
    medium: '中',
    low: '低'
  })
  expect(BOARD_PRIORITY_RANK).toEqual({
    xhigh: 0,
    high: 1,
    medium: 2,
    low: 3
  })
  expect(MAX_BOARD_ATTACHMENTS).toBe(8)
  expect(MAX_BOARD_ATTACHMENT_BYTES).toBe(20 * 1024 * 1024)

  expect(detectBoardImageMime(PNG_SAMPLE)).toBe('image/png')
  expect(detectBoardImageMime(JPEG_SAMPLE)).toBe('image/jpeg')
  expect(detectBoardImageMime(GIF_SAMPLE)).toBe('image/gif')
  expect(detectBoardImageMime(Buffer.from('GIF87a1234', 'ascii'))).toBe('image/gif')
  expect(detectBoardImageMime(WEBP_SAMPLE)).toBe('image/webp')
  expect(detectBoardImageMime(Buffer.from('not an image'))).toBeNull()
  expect(detectBoardImageMime(Buffer.alloc(0))).toBeNull()
  expect(detectBoardImageMime(Buffer.from('RIFF1234WAVE', 'ascii'))).toBeNull()
})

test('createBoardItem defaults priority to medium and validates inputs', async () => {
  await withIsolatedBoardDb(async (db) => {
    setSystemTime(new Date('2026-12-20T10:00:00.000Z'))
    const first = await createBoardItem(db, { title: '  第一个任务  ', notes: '  补充说明  ' })
    expect(first.id).toMatch(/^brd_[0-9a-f]{12}$/)
    expect(first.title).toBe('第一个任务')
    expect(first.notes).toBe('补充说明')
    expect(first.status).toBe('todo')
    expect(first.priority).toBe('medium')
    expect(first.completedAt).toBeNull()
    expect(first.createdAt).toBe('2026-12-20T10:00:00.000Z')
    expect(first.updatedAt).toBe('2026-12-20T10:00:00.000Z')
    expect(first.attachments).toEqual([])

    setSystemTime(new Date('2026-12-20T10:05:00.000Z'))
    const urgentDone = await createBoardItem(db, {
      title: '已完成紧急事项',
      notes: '   ',
      priority: 'xhigh',
      status: 'done'
    })
    expect(urgentDone.notes).toBeNull()
    expect(urgentDone.priority).toBe('xhigh')
    expect(urgentDone.status).toBe('done')
    expect(urgentDone.completedAt).toBe('2026-12-20T10:05:00.000Z')

    await expect(createBoardItem(db, { title: '   ' })).rejects.toBeInstanceOf(BoardValidationError)
    await expect(
      createBoardItem(db, { title: 'bad priority', priority: 'urgent' as schema.BoardPriority })
    ).rejects.toBeInstanceOf(BoardValidationError)
    await expect(
      createBoardItem(db, { title: 'bad status', status: 'low' as schema.BoardStatus })
    ).rejects.toBeInstanceOf(BoardValidationError)

    expect(await getBoardCounts(db)).toEqual({ todo: 1, done: 1 })
  })
})

test('listBoardItems sorts todo by priority desc then createdAt ASC and supports priority/status/query filters', async () => {
  await withIsolatedBoardDb(async (db) => {
    setSystemTime(new Date('2026-12-20T09:00:00.000Z'))
    const lowOld = await createBoardItem(db, { title: 'Low Old', priority: 'low' })
    setSystemTime(new Date('2026-12-20T09:01:00.000Z'))
    const medOld = await createBoardItem(db, { title: 'Medium Old', notes: 'Login flow' })
    setSystemTime(new Date('2026-12-20T09:02:00.000Z'))
    const highOld = await createBoardItem(db, { title: 'High Old', priority: 'high' })
    setSystemTime(new Date('2026-12-20T09:03:00.000Z'))
    const xhighOld = await createBoardItem(db, { title: 'XHigh Old', priority: 'xhigh' })
    setSystemTime(new Date('2026-12-20T09:04:00.000Z'))
    const highNew = await createBoardItem(db, { title: 'High New', priority: 'high' })
    setSystemTime(new Date('2026-12-20T09:05:00.000Z'))
    const medNew = await createBoardItem(db, { title: 'Medium New', priority: 'medium' })
    setSystemTime(new Date('2026-12-20T09:06:00.000Z'))
    const xhighNew = await createBoardItem(db, { title: 'XHigh New', priority: 'xhigh' })

    setSystemTime(new Date('2026-12-20T09:10:00.000Z'))
    const done1 = await createBoardItem(db, { title: 'Done 1', status: 'done', priority: 'low' })
    setSystemTime(new Date('2026-12-20T09:11:00.000Z'))
    const done2 = await createBoardItem(db, {
      title: 'Done 2',
      notes: 'login docs',
      status: 'done',
      priority: 'xhigh'
    })

    const active = await listBoardItems(db, { includeDone: false })
    expect(active.map((item) => item.id)).toEqual([
      xhighOld.id,
      xhighNew.id,
      highOld.id,
      highNew.id,
      medOld.id,
      medNew.id,
      lowOld.id
    ])

    const all = await listBoardItems(db)
    expect(all.map((item) => item.id)).toEqual([
      xhighOld.id,
      xhighNew.id,
      highOld.id,
      highNew.id,
      medOld.id,
      medNew.id,
      lowOld.id,
      done2.id,
      done1.id
    ])

    const highOnly = await listBoardItems(db, { priority: 'high', includeDone: false })
    expect(highOnly.map((item) => item.id)).toEqual([highOld.id, highNew.id])

    const topPriorities = await listBoardItems(db, {
      priority: ['xhigh', 'high'],
      includeDone: false
    })
    expect(topPriorities.map((item) => item.id)).toEqual([
      xhighOld.id,
      xhighNew.id,
      highOld.id,
      highNew.id
    ])

    const doneOnly = await listBoardItems(db, { status: 'done' })
    expect(doneOnly.map((item) => item.id)).toEqual([done2.id, done1.id])

    const searchLogin = await listBoardItems(db, { query: 'LOGIN' })
    expect(searchLogin.map((item) => item.id)).toEqual([medOld.id, done2.id])
  })
})

test('updateBoardItem changes priority and status/completedAt cleanly and deletes items', async () => {
  await withIsolatedBoardDb(async (db) => {
    setSystemTime(new Date('2026-12-20T11:00:00.000Z'))
    const itemA = await createBoardItem(db, { title: '任务 A' })
    setSystemTime(new Date('2026-12-20T11:01:00.000Z'))
    const itemB = await createBoardItem(db, { title: '任务 B', priority: 'high' })

    // Escalate itemA to xhigh -> moves ahead of itemB
    setSystemTime(new Date('2026-12-20T11:05:00.000Z'))
    const escalated = await updateBoardItem(db, itemA.id, { priority: 'xhigh' })
    expect(escalated?.priority).toBe('xhigh')
    expect((await listBoardItems(db, { includeDone: false })).map((i) => i.id)).toEqual([
      itemA.id,
      itemB.id
    ])

    // Mark itemA done -> sets completedAt
    setSystemTime(new Date('2026-12-20T11:10:00.000Z'))
    const markedDone = await updateBoardItem(db, itemA.id, { status: 'done' })
    expect(markedDone?.status).toBe('done')
    expect(markedDone?.completedAt).toBe('2026-12-20T11:10:00.000Z')

    // Editing while staying done preserves original completedAt
    setSystemTime(new Date('2026-12-20T11:15:00.000Z'))
    const editedDone = await updateBoardItem(db, itemA.id, {
      title: '任务 A（已更新）',
      notes: null,
      status: 'done',
      priority: 'low'
    })
    expect(editedDone?.title).toBe('任务 A（已更新）')
    expect(editedDone?.notes).toBeNull()
    expect(editedDone?.priority).toBe('low')
    expect(editedDone?.completedAt).toBe('2026-12-20T11:10:00.000Z')
    expect(editedDone?.updatedAt).toBe('2026-12-20T11:15:00.000Z')

    // Reopening clears completedAt
    setSystemTime(new Date('2026-12-20T11:20:00.000Z'))
    const reopened = await updateBoardItem(db, itemA.id, { status: 'todo' })
    expect(reopened?.status).toBe('todo')
    expect(reopened?.completedAt).toBeNull()

    await expect(
      updateBoardItem(db, itemA.id, { priority: 'invalid' as schema.BoardPriority })
    ).rejects.toBeInstanceOf(BoardValidationError)
    expect(await updateBoardItem(db, 'brd_000000000000', { title: 'missing' })).toBeNull()

    expect(await deleteBoardItem(db, itemA.id)).toBe(true)
    expect(await deleteBoardItem(db, itemA.id)).toBe(false)
    expect(await getBoardCounts(db)).toEqual({ todo: 1, done: 0 })
  })
})

test('0002_add_priority migration converts legacy status=low rows to status=todo and priority=low', async () => {
  await withIsolatedBoardDb(
    async (db, client) => {
      const now = Date.now()
      await client.execute({
        sql: 'INSERT INTO board_items (id, title, notes, status, sort_order, completed_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        args: ['brd_111111111111', 'Legacy Low', null, 'low', 0, null, now - 2000, now - 2000]
      })
      await client.execute({
        sql: 'INSERT INTO board_items (id, title, notes, status, sort_order, completed_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        args: ['brd_222222222222', 'Legacy Todo', null, 'todo', 0, null, now - 1000, now - 1000]
      })
      await client.execute({
        sql: 'INSERT INTO board_items (id, title, notes, status, sort_order, completed_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        args: ['brd_333333333333', 'Legacy Done', null, 'done', 0, now, now, now]
      })

      await applyMigrations(client, ['0002_add_priority.sql'])

      const items = await listBoardItems(db)
      const byId = new Map(items.map((item) => [item.id, item]))

      expect(byId.get('brd_111111111111')?.status).toBe('todo')
      expect(byId.get('brd_111111111111')?.priority).toBe('low')
      expect(byId.get('brd_222222222222')?.status).toBe('todo')
      expect(byId.get('brd_222222222222')?.priority).toBe('medium')
      expect(byId.get('brd_333333333333')?.status).toBe('done')
      expect(byId.get('brd_333333333333')?.priority).toBe('medium')

      // Legacy Todo (medium) sorts ahead of Legacy Low (low)
      const active = await listBoardItems(db, { includeDone: false })
      expect(active.map((item) => item.id)).toEqual(['brd_222222222222', 'brd_111111111111'])
      expect(await getBoardCounts(db)).toEqual({ todo: 2, done: 1 })
    },
    ['0000_init.sql', '0001_add_attachments.sql']
  )
})

test('image attachments validate magic bytes and limits, serialize in order, and cascade delete cleanly', async () => {
  await withIsolatedBoardDb(async (db, client) => {
    setSystemTime(new Date('2026-12-21T08:00:00.000Z'))

    // Invalid image during createBoardItem must fail BEFORE creating any card
    await expect(
      createBoardItem(db, {
        title: 'Should not exist',
        files: [{ filename: 'evil.png', data: Buffer.from('plain text payload') }]
      })
    ).rejects.toBeInstanceOf(BoardValidationError)
    expect(await listBoardItems(db)).toEqual([])

    // Oversized image (>20MB) must fail with statusCode 413 before inserting card
    const oversized = Buffer.concat([PNG_SAMPLE, Buffer.alloc(MAX_BOARD_ATTACHMENT_BYTES)])
    try {
      await createBoardItem(db, {
        title: 'Too big',
        files: [{ filename: 'huge.png', data: oversized }]
      })
      expect.unreachable('expected oversized upload to throw')
    } catch (err) {
      expect(err).toBeInstanceOf(BoardValidationError)
      expect((err as BoardValidationError).statusCode).toBe(413)
    }
    expect(await listBoardItems(db)).toEqual([])

    // Create card with 2 valid images (PNG + JPEG)
    const card = await createBoardItem(db, {
      title: 'UI 样式修复',
      priority: 'high',
      files: [
        { filename: 'shot-1.png', data: PNG_SAMPLE },
        { filename: 'shot-2.jpg', data: JPEG_SAMPLE }
      ]
    })
    expect(card.priority).toBe('high')
    expect(card.attachments).toHaveLength(2)
    expect(card.attachments[0]!.id).toMatch(/^batt_[0-9a-f]{12}$/)
    expect(card.attachments[0]!.mimeType).toBe('image/png')
    expect(card.attachments[0]!.sortOrder).toBe(0)
    expect(card.attachments[0]!.url).toBe(`/api/board/attachments/${card.attachments[0]!.id}`)
    expect(card.attachments[1]!.mimeType).toBe('image/jpeg')
    expect(card.attachments[1]!.sortOrder).toBe(1)

    // Append GIF + WebP via addBoardAttachments
    setSystemTime(new Date('2026-12-21T08:05:00.000Z'))
    const added = await addBoardAttachments(db, card.id, [
      { filename: 'anim.gif', data: GIF_SAMPLE },
      { filename: 'preview.webp', data: WEBP_SAMPLE }
    ])
    expect(added.attachments.map((a) => [a.mimeType, a.sortOrder])).toEqual([
      ['image/gif', 2],
      ['image/webp', 3]
    ])
    expect(added.item.attachments).toHaveLength(4)

    // Exceeding MAX_BOARD_ATTACHMENTS (8) is rejected cleanly (4 existing + 5 new = 9)
    await expect(
      addBoardAttachments(
        db,
        card.id,
        Array.from({ length: 5 }, (_, i) => ({ filename: `extra-${i}.png`, data: PNG_SAMPLE }))
      )
    ).rejects.toBeInstanceOf(BoardValidationError)

    // Missing item returns 404 BoardValidationError
    try {
      await addBoardAttachments(db, 'brd_000000000000', [{ filename: 'a.png', data: PNG_SAMPLE }])
      expect.unreachable('expected 404 for missing item')
    } catch (err) {
      expect(err).toBeInstanceOf(BoardValidationError)
      expect((err as BoardValidationError).statusCode).toBe(404)
    }

    // listBoardItems returns all 4 attachments in sortOrder
    const listed = await listBoardItems(db)
    expect(listed).toHaveLength(1)
    expect(listed[0]!.attachments.map((a) => a.originalName)).toEqual([
      'shot-1.png',
      'shot-2.jpg',
      'anim.gif',
      'preview.webp'
    ])

    // getBoardAttachmentBlob fetches exact binary data
    const firstAttId = listed[0]!.attachments[0]!.id
    const blobResult = await getBoardAttachmentBlob(db, firstAttId)
    expect(blobResult).not.toBeNull()
    expect(blobResult!.mimeType).toBe('image/png')
    expect(blobResult!.sizeBytes).toBe(PNG_SAMPLE.byteLength)
    expect(Buffer.compare(blobResult!.data, PNG_SAMPLE)).toBe(0)
    expect(await getBoardAttachmentBlob(db, 'batt_000000000000')).toBeNull()

    // deleteBoardAttachment deletes single attachment and cascades its blob
    expect(await deleteBoardAttachment(db, firstAttId)).toBe(true)
    expect(await deleteBoardAttachment(db, firstAttId)).toBe(false)
    expect(await getBoardAttachmentBlob(db, firstAttId)).toBeNull()
    expect((await listBoardItems(db))[0]!.attachments).toHaveLength(3)

    // deleteBoardItem cascades remaining board_attachments and board_attachment_blobs
    expect(await deleteBoardItem(db, card.id)).toBe(true)
    const remainingAtts = await client.execute('SELECT COUNT(*) AS cnt FROM board_attachments')
    const remainingBlobs = await client.execute('SELECT COUNT(*) AS cnt FROM board_attachment_blobs')
    expect(Number(remainingAtts.rows[0]?.cnt)).toBe(0)
    expect(Number(remainingBlobs.rows[0]?.cnt)).toBe(0)
  })
})
