import { expect, setSystemTime, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import type { SendChannelMessageInput } from '../../../../channels/types'
import type { SendChannelMessageResult } from '../../../../shared/channels'
import * as schema from '../db/schema'
import { createAdhocTask, createTemplates, listTasksForDate, updateTaskItem } from './engine'
import { renderAgenda } from './dailyAgenda'
import { dispatchDueTaskReminders, startTaskReminderPoller, triggerTaskReminderTest } from './reminders'

async function createTestDb() {
  const client = createClient({ url: ':memory:' })
  const db = drizzle(client, { schema })
  const migration = await readFile(new URL('../../migration_sql/0000_init.sql', import.meta.url), 'utf8')
  await client.executeMultiple(migration)
  return { client, db }
}

test('dispatches due pending tasks once without retries and re-triggers when rescheduled to future', async () => {
  const previousTimeZone = process.env.WORKBENCH_TIMEZONE
  process.env.WORKBENCH_TIMEZONE = 'Asia/Shanghai'
  const { client, db } = await createTestDb()

  // 2026-12-13 is Sunday (ISO weekday 7), 10:00 Asia/Shanghai = 02:00Z
  setSystemTime(new Date('2026-12-13T01:00:00.000Z')) // 09:00 local

  try {
    await createTemplates(db, {
      weekdays: [7],
      title: '周日复盘',
      remindTime: '09:30',
      notes: '写进时间线'
    })
    const dueAdhoc = await createAdhocTask(db, {
      taskDate: '2026-12-13',
      title: '吃药',
      remindTime: '09:45'
    })
    await createAdhocTask(db, {
      taskDate: '2026-12-13',
      title: '晚间任务',
      remindTime: '20:00'
    })
    await createAdhocTask(db, {
      taskDate: '2026-12-12',
      title: '昨天未处理任务',
      remindTime: '09:00'
    })
    const doneTask = await createAdhocTask(db, {
      taskDate: '2026-12-13',
      title: '已完成任务',
      remindTime: '09:15'
    })
    await updateTaskItem(db, doneTask.id, { status: 'done' })

    const cancelledTask = await createAdhocTask(db, {
      taskDate: '2026-12-13',
      title: '已取消任务',
      remindTime: '09:20'
    })
    await updateTaskItem(db, cancelledTask.id, { status: 'cancelled' })

    const sent: SendChannelMessageInput[] = []
    const send = async (input: SendChannelMessageInput): Promise<SendChannelMessageResult> => {
      sent.push(input)
      return { ok: true, allSucceeded: true, results: [{ channelId: 'wechat', ok: true, clientId: 'c1' }] }
    }

    const now10 = new Date('2026-12-13T02:00:00.000Z') // 10:00 local
    const first = await dispatchDueTaskReminders(db, send, { now: now10 })
    expect(first.sentCount).toBe(2)
    expect(first.failedCount).toBe(0)
    expect(sent).toHaveLength(2)
    expect(sent[0]?.text).toBe('任务提醒（09:30）\n周日复盘\n备注：写进时间线')
    expect(sent[1]?.text).toBe('任务提醒（09:45）\n吃药')

    const agenda = await sent[0]!.image!()
    expect(agenda.subarray(1, 4).toString()).toBe('PNG')
    // 2x Retina width (1200px) and dynamic content height
    expect(agenda.readUInt32BE(16)).toBe(1200)
    expect(agenda.readUInt32BE(20)).toBeGreaterThan(300)
    expect(agenda.equals(await sent[1]!.image!())).toBe(false)

    // Plain (non-highlighted) agenda image for normal task replies differs from highlighted reminder image
    const todayTasks = await listTasksForDate(db, '2026-12-13')
    const plainAgenda = await renderAgenda(todayTasks, { taskDate: '2026-12-13', weekdayLabel: '周日' })
    expect(plainAgenda.subarray(1, 4).toString()).toBe('PNG')
    expect(plainAgenda.readUInt32BE(16)).toBe(1200)
    expect(plainAgenda.equals(agenda)).toBe(false)

    const emptyAgenda = await renderAgenda([], { taskDate: '2026-12-14', weekdayLabel: '周一' })
    expect(emptyAgenda.subarray(1, 4).toString()).toBe('PNG')
    expect(emptyAgenda.readUInt32BE(16)).toBe(1200)

    // Second poll at the same/later time must not re-send
    const second = await dispatchDueTaskReminders(db, send, { now: new Date('2026-12-13T02:00:05.000Z') })
    expect(second.sentCount).toBe(0)
    expect(second.itemIds).toEqual([])
    expect(sent).toHaveLength(2)

    // Reschedule ad-hoc task into future (11:00 local = 03:00Z) resets remindedAt
    setSystemTime(now10)
    const firstKey = sent[1]?.dedupeKey
    await updateTaskItem(db, dueAdhoc.id, { remindTime: '11:00' })

    const third = await dispatchDueTaskReminders(db, send, { now: new Date('2026-12-13T03:00:00.000Z') })
    expect(third.sentCount).toBe(1)
    expect(third.itemIds).toEqual([dueAdhoc.id])
    expect(sent[2]?.text).toBe('任务提醒（11:00）\n吃药')
    expect(sent[2]?.dedupeKey).not.toBe(firstKey)
  } finally {
    setSystemTime()
    if (previousTimeZone === undefined) delete process.env.WORKBENCH_TIMEZONE
    else process.env.WORKBENCH_TIMEZONE = previousTimeZone
    client.close()
  }
})

test('does not retry failed or throwing sends and poller stops cleanly on close', async () => {
  const previousTimeZone = process.env.WORKBENCH_TIMEZONE
  process.env.WORKBENCH_TIMEZONE = 'Asia/Shanghai'
  const { client, db } = await createTestDb()
  const now = new Date('2026-12-13T02:00:00.000Z') // 10:00 local
  setSystemTime(now)

  try {
    await createAdhocTask(db, { taskDate: '2026-12-13', title: '失败不重试A', remindTime: '09:00' })
    await createAdhocTask(db, { taskDate: '2026-12-13', title: '抛错不重试B', remindTime: '09:10' })

    const warnings: string[] = []
    let calls = 0
    const send = async (): Promise<SendChannelMessageResult> => {
      calls += 1
      if (calls === 1) {
        return { ok: false, allSucceeded: false, results: [{ channelId: 'wechat', ok: false, error: '未绑定' }] }
      }
      throw new Error('网络异常')
    }

    const res1 = await dispatchDueTaskReminders(db, send, {
      now,
      logger: { warn: (...args) => warnings.push(args.join(' ')) }
    })
    expect(res1.sentCount).toBe(0)
    expect(res1.failedCount).toBe(2)
    expect(warnings).toHaveLength(2)

    // Subsequent poll will not retry already-attempted reminders
    const res2 = await dispatchDueTaskReminders(db, send, { now })
    expect(res2.itemIds).toEqual([])
    expect(calls).toBe(2)

    // Poller periodic execution & clean shutdown
    await createAdhocTask(db, { taskDate: '2026-12-13', title: '轮询触发', remindTime: '09:30' })
    const polled: string[] = []
    const poller = startTaskReminderPoller({
      getDb: () => db,
      intervalMs: 20,
      send: async (input) => {
        polled.push(input.text)
        return { ok: true, allSucceeded: true, results: [{ channelId: 'wechat', ok: true, clientId: 'c2' }] }
      }
    })
    await Bun.sleep(60)
    await poller.close()
    expect(polled).toEqual(['任务提醒（09:30）\n轮询触发'])
  } finally {
    setSystemTime()
    if (previousTimeZone === undefined) delete process.env.WORKBENCH_TIMEZONE
    else process.env.WORKBENCH_TIMEZONE = previousTimeZone
    client.close()
  }
})

test('triggerTaskReminderTest dispatches due tasks first and falls back to preview without marking remindedAt', async () => {
  const previousTimeZone = process.env.WORKBENCH_TIMEZONE
  process.env.WORKBENCH_TIMEZONE = 'Asia/Shanghai'
  const { client, db } = await createTestDb()
  const now = new Date('2026-12-13T02:00:00.000Z') // 10:00 local
  setSystemTime(now)

  try {
    const sent: Array<{ text: string; png: Buffer }> = []
    const send = async (input: SendChannelMessageInput): Promise<SendChannelMessageResult> => {
      const png = input.image ? await input.image() : Buffer.alloc(0)
      sent.push({ text: input.text, png })
      return { ok: true, allSucceeded: true, results: [{ channelId: 'wechat', ok: true, clientId: 'test-1' }] }
    }

    // 1. No tasks today -> sends synthetic test preview with PNG
    const emptyRes = await triggerTaskReminderTest(db, send, { now })
    expect(emptyRes).toMatchObject({ mode: 'test', ok: true, allSucceeded: true, taskTitle: '测试提醒任务' })
    expect(sent[0]?.text).toContain('任务提醒（10:00）\n测试提醒任务')
    expect(sent[0]?.png.subarray(1, 4).toString()).toBe('PNG')
    expect(sent[0]?.png.readUInt32BE(16)).toBe(1200)

    // 2. Only future task -> sends test preview using future task without setting remindedAt
    const future = await createAdhocTask(db, { taskDate: '2026-12-13', title: '下午开会', remindTime: '15:00' })
    const futureRes = await triggerTaskReminderTest(db, send, { now })
    expect(futureRes).toMatchObject({ mode: 'test', ok: true, allSucceeded: true, taskTitle: '下午开会' })
    expect((await listTasksForDate(db, '2026-12-13')).find(t => t.id === future.id)?.remindedAt).toBeNull()

    // 3. Due task exists -> dispatches due mode and marks remindedAt
    const due = await createAdhocTask(db, { taskDate: '2026-12-13', title: '立刻提醒', remindTime: '09:50' })
    const dueRes = await triggerTaskReminderTest(db, send, { now })
    expect(dueRes).toMatchObject({ mode: 'due', ok: true, allSucceeded: true, sentCount: 1, itemIds: [due.id] })
    expect((await listTasksForDate(db, '2026-12-13')).find(t => t.id === due.id)?.remindedAt).not.toBeNull()
  } finally {
    setSystemTime()
    if (previousTimeZone === undefined) delete process.env.WORKBENCH_TIMEZONE
    else process.env.WORKBENCH_TIMEZONE = previousTimeZone
    client.close()
  }
})

test('batches due tasks at the same remindTime into one combined message and one multi-highlighted PNG', async () => {
  const previousTimeZone = process.env.WORKBENCH_TIMEZONE
  process.env.WORKBENCH_TIMEZONE = 'Asia/Shanghai'
  const { client, db } = await createTestDb()

  // 2026-12-22 21:00 Asia/Shanghai
  setSystemTime(new Date('2026-12-22T13:00:00.000Z'))

  try {
    const t1 = await createAdhocTask(db, {
      taskDate: '2026-12-22',
      title: '喷药',
      remindTime: '22:00',
      notes: '睡前记得'
    })
    const t2 = await createAdhocTask(db, {
      taskDate: '2026-12-22',
      title: '煮鸡蛋',
      remindTime: '22:00'
    })

    const sent: SendChannelMessageInput[] = []
    const send = async (input: SendChannelMessageInput): Promise<SendChannelMessageResult> => {
      sent.push(input)
      return { ok: true, allSucceeded: true, results: [{ channelId: 'wechat', ok: true, clientId: 'batch-1' }] }
    }

    const now22 = new Date('2026-12-22T14:00:00.000Z') // 22:00 Asia/Shanghai
    const res = await dispatchDueTaskReminders(db, send, { now: now22 })
    expect(res.sentCount).toBe(2)
    expect(res.failedCount).toBe(0)
    expect(res.itemIds).toEqual([t1.id, t2.id])
    expect(sent).toHaveLength(1)
    expect(sent[0]?.text).toBe('任务提醒（22:00）\n1. 喷药\n   备注：睡前记得\n2. 煮鸡蛋')

    const batchPng = await sent[0]!.image!()
    expect(batchPng.subarray(1, 4).toString()).toBe('PNG')
    expect(batchPng.readUInt32BE(16)).toBe(1200)

    const todayTasks = await listTasksForDate(db, '2026-12-22')
    const singlePng = await renderAgenda(todayTasks, { taskDate: '2026-12-22', weekdayLabel: '周二', id: t1.id })
    const plainPng = await renderAgenda(todayTasks, { taskDate: '2026-12-22', weekdayLabel: '周二' })
    expect(batchPng.equals(singlePng)).toBe(false)
    expect(batchPng.equals(plainPng)).toBe(false)

    // Subsequent poll does not re-send
    const second = await dispatchDueTaskReminders(db, send, { now: new Date('2026-12-22T14:00:05.000Z') })
    expect(second.sentCount).toBe(0)
    expect(second.itemIds).toEqual([])
    expect(sent).toHaveLength(1)
  } finally {
    setSystemTime()
    if (previousTimeZone === undefined) delete process.env.WORKBENCH_TIMEZONE
    else process.env.WORKBENCH_TIMEZONE = previousTimeZone
    client.close()
  }
})
