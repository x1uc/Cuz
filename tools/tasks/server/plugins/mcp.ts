import { z } from 'zod'
import { attachReplyImage } from '../../../../channels/attachments'
import * as tasksSchema from '../db/schema'
import { renderAgenda } from '../lib/dailyAgenda'
import {
  createAdhocTask,
  createTemplates,
  getConfiguredTimeZone,
  getIsoWeekday,
  getTodayDateStr,
  isValidDateStr,
  listTasksForDate,
  listTemplates,
  normalizeRemindTime,
  updateTaskItem,
  updateTemplate,
  WEEKDAY_LABELS
} from '../lib/engine'

function resolveAgendaDateForWeekdays(weekdays: number[], today: string): string {
  const [y, m, d] = today.split('-').map(Number)
  if (!y || !m || !d) return today
  const daySet = new Set(weekdays)

  for (let offset = 0; offset < 7; offset += 1) {
    const dt = new Date(Date.UTC(y, m - 1, d + offset))
    const dateStr = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
    if (daySet.has(getIsoWeekday(dateStr))) {
      return dateStr
    }
  }
  return today
}

function attachTaskAgenda(token: unknown, dateStr: string, imageOnly = true): void {
  if (typeof token !== 'string' || !token) return
  attachReplyImage(token, async () => {
    await ensureSqlitePragmas()
    const db = useSqliteDb(tasksSchema)
    const tasks = await listTasksForDate(db, dateStr)
    const weekday = getIsoWeekday(dateStr)
    return renderAgenda(tasks, {
      taskDate: dateStr,
      weekdayLabel: WEEKDAY_LABELS[weekday] ?? ''
    })
  }, { imageOnly })
}

export default defineNitroPlugin(() => {
  registerMcpPlugin('tasks', (server) => {
    // 1. tasks_create (both ad-hoc date task & weekly Mon-Sun template)
    server.registerTool(
      'tasks_create',
      {
        title: '新增定时日程或周模板',
        description: '仅用于明确带具体 HH:mm 提醒时间的单日日程或每周固定重复模板（若为 `task ...` 开头或无具体提醒时间/周期的普通待办与接的活，请改用 board_create 写入任务看板）。传 date（如 2026-11-30，不传默认今天）创建某天的临时定时任务；传 weekday（1=周一…7=周日）或 weekdays 数组创建每周重复模板。成功后工作台会自动发送最新日程图，回复只需极简一句话兜底。',
        inputSchema: {
          title: z.string().min(1).describe('任务标题'),
          remindTime: z.string().describe('提醒时间，24小时制 HH:mm，例如 "09:00" 或 "21:30"'),
          date: z.string().optional().describe('临时任务日期 YYYY-MM-DD（不传 weekday/weekdays 时默认今天）'),
          weekday: z.number().int().min(1).max(7).optional().describe('周模板星期几：1=周一, 2=周二, ..., 7=周日'),
          weekdays: z.array(z.number().int().min(1).max(7)).optional().describe('批量创建多天周模板，例如 [1,2,3,4,5] 表示工作日'),
          notes: z.string().optional().describe('可选备注说明')
        }
      },
      async (args, extra) => {
        await ensureSqlitePragmas()
        const db = useSqliteDb(tasksSchema)

        const remindTime = normalizeRemindTime(args.remindTime)
        if (!remindTime) {
          return {
            isError: true,
            content: [{ type: 'text', text: `提醒时间格式无效：${args.remindTime}，请使用 HH:mm（例如 09:30）。` }]
          }
        }

        const weekdays = args.weekdays && args.weekdays.length > 0
          ? args.weekdays
          : args.weekday !== undefined
            ? [args.weekday]
            : []

        if (weekdays.length > 0) {
          const templates = await createTemplates(db, {
            weekdays,
            title: args.title,
            remindTime,
            notes: args.notes ?? null
          })
          attachTaskAgenda(
            extra.requestInfo?.headers['x-workbench-turn'],
            resolveAgendaDateForWeekdays(weekdays, getTodayDateStr())
          )
          return {
            content: [{
              type: 'text',
              text: JSON.stringify({ kind: 'template', items: templates }, null, 2)
            }]
          }
        }

        const taskDate = args.date?.trim() || getTodayDateStr()
        if (!isValidDateStr(taskDate)) {
          return {
            isError: true,
            content: [{ type: 'text', text: `日期格式无效：${taskDate}，请使用 YYYY-MM-DD。` }]
          }
        }

        const item = await createAdhocTask(db, {
          taskDate,
          title: args.title,
          remindTime,
          notes: args.notes ?? null
        })
        attachTaskAgenda(extra.requestInfo?.headers['x-workbench-turn'], item.taskDate)

        return {
          content: [{
            type: 'text',
            text: JSON.stringify({ kind: 'task', item }, null, 2)
          }]
        }
      }
    )

    // 2. tasks_complete
    server.registerTool(
      'tasks_complete',
      {
        title: '完成定时日程任务',
        description: '将日程提醒中指定 ID（tsk_xxx）的定时任务标记为已完成（done）；普通看板任务请用 board_update。成功后工作台会自动发送最新日程图，回复只需极简一句话兜底。',
        inputSchema: {
          id: z.string().min(1).describe('任务实例 ID，如 tsk_xxxxxxxxxxxx')
        }
      },
      async ({ id }, extra) => {
        await ensureSqlitePragmas()
        const db = useSqliteDb(tasksSchema)
        const item = await updateTaskItem(db, id, { status: 'done' })
        if (!item) {
          return {
            isError: true,
            content: [{ type: 'text', text: `未找到任务：${id}` }]
          }
        }
        attachTaskAgenda(extra.requestInfo?.headers['x-workbench-turn'], item.taskDate)
        return {
          content: [{ type: 'text', text: JSON.stringify({ item }, null, 2) }]
        }
      }
    )

    // 3. tasks_cancel
    server.registerTool(
      'tasks_cancel',
      {
        title: '取消定时日程任务',
        description: '取消日程提醒中指定任务：传入任务实例 ID（tsk_xxx）将当天该定时任务标记为已取消（不影响周模板）；传入模板 ID（tpl_xxx）则停用该周模板。成功后工作台会自动发送最新日程图，回复只需极简一句话兜底。',
        inputSchema: {
          id: z.string().min(1).describe('任务实例 ID（tsk_xxx）或周模板 ID（tpl_xxx）')
        }
      },
      async ({ id }, extra) => {
        await ensureSqlitePragmas()
        const db = useSqliteDb(tasksSchema)

        if (id.startsWith('tpl_')) {
          const tpl = await updateTemplate(db, id, { isActive: false })
          if (!tpl) {
            return {
              isError: true,
              content: [{ type: 'text', text: `未找到周模板：${id}` }]
            }
          }
          attachTaskAgenda(
            extra.requestInfo?.headers['x-workbench-turn'],
            resolveAgendaDateForWeekdays([tpl.weekday], getTodayDateStr())
          )
          return {
            content: [{ type: 'text', text: JSON.stringify({ kind: 'template', item: tpl }, null, 2) }]
          }
        }

        const item = await updateTaskItem(db, id, { status: 'cancelled' })
        if (!item) {
          return {
            isError: true,
            content: [{ type: 'text', text: `未找到任务：${id}` }]
          }
        }
        attachTaskAgenda(extra.requestInfo?.headers['x-workbench-turn'], item.taskDate)
        return {
          content: [{ type: 'text', text: JSON.stringify({ kind: 'task', item }, null, 2) }]
        }
      }
    )

    // 4. tasks_list
    server.registerTool(
      'tasks_list',
      {
        title: '查看某天日程提醒与周模板',
        description: '查看日程提醒中指定日期（默认今天）的按时提醒任务清单（含由周模板展开的任务与单日定时任务），可选一并返回周一至周日的模板列表；普通未定时间的待办请调用 board_list。单日查询时工作台会自动发送日程图，回复只需极简一句话兜底；传 includeTemplates 时再完整列出模板。',
        inputSchema: {
          date: z.string().optional().describe('要查询的日期 YYYY-MM-DD，默认今天'),
          includeTemplates: z.boolean().optional().describe('是否一并返回周一至周日的重复模板（默认 false）')
        }
      },
      async (args, extra) => {
        await ensureSqlitePragmas()
        const db = useSqliteDb(tasksSchema)
        const date = args.date?.trim() || getTodayDateStr()
        if (!isValidDateStr(date)) {
          return {
            isError: true,
            content: [{ type: 'text', text: `日期格式无效：${date}，请使用 YYYY-MM-DD。` }]
          }
        }

        const items = await listTasksForDate(db, date)
        attachTaskAgenda(
          extra.requestInfo?.headers['x-workbench-turn'],
          date,
          !args.includeTemplates
        )
        const payload: Record<string, unknown> = {
          date,
          today: getTodayDateStr(),
          timeZone: getConfiguredTimeZone(),
          items
        }

        if (args.includeTemplates) {
          payload.templates = await listTemplates(db)
        }

        return {
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }]
        }
      }
    )
  })
})
