import { setTimeout as sleep } from 'node:timers/promises'
import { and, asc, eq, isNull, lte } from 'drizzle-orm'
import type { SendChannelMessageInput } from '../../../../channels/types'
import type { SendChannelMessageResult } from '../../../../shared/channels'
import { tasksItems } from '../db/schema'
import { renderAgenda } from './dailyAgenda'
import {
  ensureDateMaterialized,
  getConfiguredTimeZone,
  getIsoWeekday,
  getTodayDateStr,
  listTasksForDate,
  serializeTaskItem,
  WEEKDAY_LABELS,
  type SerializedTaskItem,
  type TasksDb
} from './engine'

export type TaskReminderSender = (input: SendChannelMessageInput) => Promise<SendChannelMessageResult>

export function formatTaskReminderMessage(task: SerializedTaskItem): string {
  const lines = [`任务提醒（${task.remindTime}）`, task.title]
  if (task.notes) lines.push(`备注：${task.notes}`)
  return lines.join('\n')
}

export function formatTaskReminderBatchMessage(tasks: SerializedTaskItem[]): string {
  if (tasks.length === 1) return formatTaskReminderMessage(tasks[0]!)
  const remindTime = tasks[0]?.remindTime ?? ''
  const lines = [`任务提醒（${remindTime}）`]
  for (const [index, task] of tasks.entries()) {
    lines.push(`${index + 1}. ${task.title}`)
    if (task.notes) lines.push(`   备注：${task.notes}`)
  }
  return lines.join('\n')
}

export async function dispatchDueTaskReminders(
  db: TasksDb,
  send: TaskReminderSender,
  options: {
    now?: Date
    logger?: Pick<Console, 'warn'>
  } = {}
): Promise<{
  checkedAt: string
  sentCount: number
  failedCount: number
  itemIds: string[]
}> {
  const now = options.now ?? new Date()
  const logger = options.logger ?? console
  const today = getTodayDateStr(now)

  await ensureDateMaterialized(db, today)

  const dueRows = await db
    .select()
    .from(tasksItems)
    .where(and(
      eq(tasksItems.taskDate, today),
      eq(tasksItems.status, 'pending'),
      isNull(tasksItems.remindedAt),
      lte(tasksItems.remindAt, now)
    ))
    .orderBy(asc(tasksItems.remindAt), asc(tasksItems.createdAt))

  let sentCount = 0
  let failedCount = 0
  const itemIds: string[] = []
  const claimedByTime = new Map<string, Array<{ row: typeof dueRows[number]; serialized: SerializedTaskItem }>>()

  for (const row of dueRows) {
    const claimed = await db
      .update(tasksItems)
      .set({ remindedAt: now, updatedAt: now })
      .where(and(
        eq(tasksItems.id, row.id),
        eq(tasksItems.status, 'pending'),
        isNull(tasksItems.remindedAt)
      ))
      .returning({ id: tasksItems.id })

    if (claimed.length === 0) continue

    itemIds.push(row.id)
    const serialized = serializeTaskItem({ ...row, remindedAt: now, updatedAt: now })
    const group = claimedByTime.get(row.remindTime) ?? []
    group.push({ row, serialized })
    claimedByTime.set(row.remindTime, group)
  }

  for (const [remindTime, group] of claimedByTime) {
    const tasks = group.map(entry => entry.serialized)
    const first = group[0]!
    const ids = tasks.map(task => task.id)
    const labelIds = ids.join(',')
    const text = formatTaskReminderBatchMessage(tasks)
    const dedupeKey = group.length === 1
      ? `tasks:reminder:${first.row.id}:${first.row.remindAt.getTime()}`
      : `tasks:reminder:batch:${today}:${remindTime}:${[...ids].sort().join(',')}:${first.row.remindAt.getTime()}`

    try {
      const result = await send({
        text,
        source: 'tasks',
        dedupeKey,
        async image() {
          return renderAgenda(await listTasksForDate(db, today), {
            taskDate: today,
            weekdayLabel: first.serialized.weekdayLabel,
            ids
          })
        }
      })
      for (const delivery of result.results) {
        if (delivery.imageError) {
          logger.warn(`[tasks] 日程图发送失败 (${labelIds}, ${delivery.channelId}): ${delivery.imageError}`)
        }
      }
      if (result.ok) {
        sentCount += group.length
      } else {
        failedCount += group.length
        const errors = result.results
          .filter(item => !item.ok && item.error)
          .map(item => `${item.channelId}: ${item.error}`)
          .join('; ')
        logger.warn(`[tasks] 提醒推送未送达 (${labelIds}): ${errors || '无可用渠道'}`)
      }
    } catch (error) {
      failedCount += group.length
      logger.warn(
        `[tasks] 提醒推送异常 (${labelIds}):`,
        error instanceof Error ? error.message : String(error)
      )
    }
  }

  return {
    checkedAt: now.toISOString(),
    sentCount,
    failedCount,
    itemIds
  }
}

function getCurrentLocalTimeStr(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: getConfiguredTimeZone(),
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(now)
  const hh = parts.find(p => p.type === 'hour')?.value ?? '09'
  const mm = parts.find(p => p.type === 'minute')?.value ?? '00'
  return `${hh}:${mm}`
}

export async function triggerTaskReminderTest(
  db: TasksDb,
  send: TaskReminderSender,
  options: {
    now?: Date
    logger?: Pick<Console, 'warn'>
  } = {}
) {
  const now = options.now ?? new Date()
  const logger = options.logger ?? console

  const due = await dispatchDueTaskReminders(db, send, { now, logger })
  if (due.itemIds.length > 0) {
    return {
      mode: 'due' as const,
      ok: due.sentCount > 0,
      allSucceeded: due.failedCount === 0,
      sentCount: due.sentCount,
      failedCount: due.failedCount,
      itemIds: due.itemIds
    }
  }

  const today = getTodayDateStr(now)
  const todayTasks = await listTasksForDate(db, today)
  const activeTasks = todayTasks.filter(task => task.status !== 'cancelled')
  const weekday = getIsoWeekday(today)

  const target: SerializedTaskItem =
    activeTasks.find(task => task.status === 'pending')
    ?? activeTasks[0]
    ?? {
      id: 'test_preview',
      taskDate: today,
      weekday,
      weekdayLabel: WEEKDAY_LABELS[weekday] ?? '今日',
      templateId: null,
      isFromTemplate: false,
      title: '测试提醒任务',
      notes: '这是一条来自任务页面的测试提醒',
      remindTime: getCurrentLocalTimeStr(now),
      remindAt: now.toISOString(),
      status: 'pending',
      remindedAt: null,
      completedAt: null,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString()
    }

  const agendaTasks = activeTasks.length > 0 ? activeTasks : [target]
  const matchedGroup = activeTasks.length > 0
    ? activeTasks.filter(task => task.status === target.status && task.remindTime === target.remindTime)
    : []
  const targetGroup = matchedGroup.length > 0 ? matchedGroup : [target]
  const targetIds = targetGroup.map(task => task.id)

  const delivery = await send({
    text: formatTaskReminderBatchMessage(targetGroup),
    source: 'tasks',
    image: async () => renderAgenda(agendaTasks, {
      taskDate: today,
      weekdayLabel: target.weekdayLabel,
      ids: targetIds
    })
  })

  for (const item of delivery.results) {
    if (item.imageError) {
      logger.warn(`[tasks] 测试日程图发送失败 (${item.channelId}): ${item.imageError}`)
    }
  }

  return {
    mode: 'test' as const,
    ok: delivery.ok,
    allSucceeded: delivery.allSucceeded,
    taskTitle: targetGroup.map(task => task.title).join('、'),
    results: delivery.results
  }
}

export function startTaskReminderPoller(options: {
  getDb: () => TasksDb
  ensureReady?: () => Promise<void>
  send: TaskReminderSender
  intervalMs?: number
  logger?: Pick<Console, 'warn'>
}) {
  const intervalMs = options.intervalMs ?? 5_000
  const logger = options.logger ?? console
  const controller = new AbortController()

  const loop = (async () => {
    while (!controller.signal.aborted) {
      try {
        await sleep(intervalMs, undefined, { signal: controller.signal })
      } catch {
        if (controller.signal.aborted) break
        throw new Error('Task reminder sleep interrupted unexpectedly')
      }

      if (controller.signal.aborted) break

      try {
        await options.ensureReady?.()
        await dispatchDueTaskReminders(options.getDb(), options.send, { logger })
      } catch (error) {
        if (controller.signal.aborted) break
        logger.warn(
          '[tasks] 定时提醒轮询失败：',
          error instanceof Error ? error.message : String(error)
        )
      }
    }
  })()

  return {
    async close() {
      controller.abort()
      await loop
    }
  }
}
