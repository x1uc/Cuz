import { expect, setSystemTime, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import * as schema from '../db/schema'
import { createAdhocTask, createTemplates, getDueReminders, listTasksForDate } from './engine'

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

    const reminders = await getDueReminders(db, { now: new Date('2026-12-01T02:00:00Z'), markAsReminded: false })
    expect(reminders.items.map(task => task.id)).toEqual([adhoc.id])

    setSystemTime(new Date('2026-12-09T04:00:00.000Z'))
    expect((await listTasksForDate(db, '2026-12-08')).map(task => task.templateId)).toEqual([tuesday.id])
  } finally {
    setSystemTime()
    if (previousTimeZone === undefined) delete process.env.WORKBENCH_TIMEZONE
    else process.env.WORKBENCH_TIMEZONE = previousTimeZone
    client.close()
  }
})
