import { setTimeout as sleep } from 'node:timers/promises'
import { and, asc, eq, isNull, lte } from 'drizzle-orm'
import type { SendChannelMessageInput } from '../../../../channels/types'
import type { SendChannelMessageResult } from '../../../../shared/channels'
import { tasksItems } from '../db/schema'
import {
  ensureDateMaterialized,
  getTodayDateStr,
  serializeTaskItem,
  type SerializedTaskItem,
  type TasksDb
} from './engine'

export type TaskReminderSender = (input: SendChannelMessageInput) => Promise<SendChannelMessageResult>

export function formatTaskReminderMessage(task: SerializedTaskItem): string {
  const lines = [`任务提醒（${task.remindTime}）`, task.title]
  if (task.notes) lines.push(`备注：${task.notes}`)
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
    const text = formatTaskReminderMessage(serialized)
    const dedupeKey = `tasks:reminder:${row.id}:${row.remindAt.getTime()}`

    try {
      const result = await send({
        text,
        source: 'tasks',
        dedupeKey
      })
      if (result.ok) {
        sentCount += 1
      } else {
        failedCount += 1
        const errors = result.results
          .filter(item => !item.ok && item.error)
          .map(item => `${item.channelId}: ${item.error}`)
          .join('; ')
        logger.warn(`[tasks] 提醒推送未送达 (${row.id}): ${errors || '无可用渠道'}`)
      }
    } catch (error) {
      failedCount += 1
      logger.warn(
        `[tasks] 提醒推送异常 (${row.id}):`,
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
