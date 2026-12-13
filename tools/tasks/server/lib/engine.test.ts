import { expect, setSystemTime, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { eq } from 'drizzle-orm'
import * as schema from '../db/schema'
import { createAdhocTask, createTemplates, deleteTemplate, listTasksForDate, updateTaskItem } from './engine'

test('weekly templates start on their local creation date', async () => {
  const client = createClient({ url: ':memory:' })
  const db = drizzle(client, { schema })
  const previousTimeZone = process.env.WORKBENCH_TIMEZONE
  const createdAt = new Date('2026-12-07T16:15:00.000Z') // 00:15 on Tuesday in Hong Kong
  process.env.WORKBENCH_TIMEZONE = 'Asia/Hong_Kong'
  setSystemTime(createdAt)

  try {
    const migration = await readFile(new URL('../../migration_sql/0000_init.sql', import.meta.url), 'utf8')
    await client.executeMultiple(migration)
    const templates = await createTemplates(db, { weekdays: [1, 2], title: 'weekly task', remindTime: '00:05' })
    const tuesday = templates.find(template => template.weekday === 2)!
    expect(await listTasksForDate(db, '2026-12-07')).toEqual([])
    expect(await listTasksForDate(db, '2026-12-01')).toEqual([])
    expect((await listTasksForDate(db, '2026-12-08')).map(task => task.templateId)).toEqual([tuesday.id])
    expect((await listTasksForDate(db, '2026-12-15')).map(task => task.templateId)).toEqual([tuesday.id])

    const adhoc = await createAdhocTask(db, { taskDate: '2026-12-01', title: 'manual task', remindTime: '09:00' })
    expect((await listTasksForDate(db, '2026-12-01')).map(task => task.id)).toEqual([adhoc.id])

    setSystemTime(new Date('2026-12-09T04:00:00.000Z'))
    expect((await listTasksForDate(db, '2026-12-08')).map(task => task.templateId)).toEqual([tuesday.id])
  } finally {
    setSystemTime()
    if (previousTimeZone === undefined) delete process.env.WORKBENCH_TIMEZONE
    else process.env.WORKBENCH_TIMEZONE = previousTimeZone
    client.close()
  }
})

test('deleteTemplate cascade-deletes all materialized tasks and 0001 migration enforces SQLite ON DELETE CASCADE', async () => {
  const client = createClient({ url: ':memory:' })
  const db = drizzle(client, { schema })
  const previousTimeZone = process.env.WORKBENCH_TIMEZONE
  process.env.WORKBENCH_TIMEZONE = 'Asia/Shanghai'
  setSystemTime(new Date('2026-12-07T01:00:00.000Z')) // Monday 2026-12-07

  try {
    await client.execute('PRAGMA foreign_keys = ON;')
    const sql0 = await readFile(new URL('../../migration_sql/0000_init.sql', import.meta.url), 'utf8')
    const sql1 = await readFile(new URL('../../migration_sql/0001_cascade_delete_template_tasks.sql', import.meta.url), 'utf8')

    for (const stmt of sql0.split('--> statement-breakpoint').map(s => s.trim()).filter(Boolean)) {
      await client.execute(stmt)
    }
    const tx = await client.transaction('write')
    for (const stmt of sql1.split('--> statement-breakpoint').map(s => s.trim()).filter(Boolean)) {
      await tx.execute(stmt)
    }
    await tx.commit()

    const [tplA, tplB] = await createTemplates(db, { weekdays: [1, 2], title: '周例会', remindTime: '09:00' })
    const [tplA2] = await createTemplates(db, { weekdays: [1], title: '保留模板', remindTime: '11:00' })
    const adhoc = await createAdhocTask(db, { taskDate: '2026-12-07', title: '临时任务', remindTime: '14:00' })

    // Materialize tplA across multiple Mondays and set done / cancelled / reminded states
    const dec07 = await listTasksForDate(db, '2026-12-07')
    const dec14 = await listTasksForDate(db, '2026-12-14')
    const dec21 = await listTasksForDate(db, '2026-12-21')

    const itemDec07 = dec07.find(t => t.templateId === tplA!.id)!
    const itemDec14 = dec14.find(t => t.templateId === tplA!.id)!
    const itemDec21 = dec21.find(t => t.templateId === tplA!.id)!
    await updateTaskItem(db, itemDec07.id, { status: 'done', remindedAt: new Date('2026-12-07T01:00:00.000Z') })
    await updateTaskItem(db, itemDec14.id, { status: 'cancelled' })
    expect(itemDec21.status).toBe('pending')

    // Deleting non-existent template returns false
    expect(await deleteTemplate(db, 'tpl_missing')).toBe(false)

    // Deleting tplA removes all its instances across dates and statuses, leaving adhoc & tplA2 intact
    expect(await deleteTemplate(db, tplA!.id)).toBe(true)
    expect((await listTasksForDate(db, '2026-12-07')).map(t => t.id)).not.toContain(itemDec07.id)
    expect((await listTasksForDate(db, '2026-12-14')).map(t => t.id)).not.toContain(itemDec14.id)
    expect((await listTasksForDate(db, '2026-12-21')).map(t => t.id)).not.toContain(itemDec21.id)
    expect((await listTasksForDate(db, '2026-12-07')).map(t => t.id)).toContain(adhoc.id)
    expect((await listTasksForDate(db, '2026-12-07')).some(t => t.templateId === tplA2!.id)).toBe(true)

    // Direct SQLite DELETE FROM tasks_templates triggers ON DELETE CASCADE
    await listTasksForDate(db, '2026-12-08')
    const tuesdayRowsBefore = await db.select().from(schema.tasksItems).where(eq(schema.tasksItems.templateId, tplB!.id))
    expect(tuesdayRowsBefore).toHaveLength(1)

    await client.execute({ sql: 'DELETE FROM tasks_templates WHERE id = ?', args: [tplB!.id] })
    const tuesdayRowsAfter = await db.select().from(schema.tasksItems).where(eq(schema.tasksItems.templateId, tplB!.id))
    expect(tuesdayRowsAfter).toHaveLength(0)
  } finally {
    setSystemTime()
    if (previousTimeZone === undefined) delete process.env.WORKBENCH_TIMEZONE
    else process.env.WORKBENCH_TIMEZONE = previousTimeZone
    client.close()
  }
})
