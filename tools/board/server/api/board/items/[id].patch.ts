import * as boardSchema from '../../../db/schema'
import type { BoardPriority, BoardStatus } from '../../../db/schema'
import { isValidBoardPriority, isValidBoardStatus, updateBoardItem } from '../../../lib/engine'

export default defineEventHandler(async (event) => {
  await ensureSqlitePragmas()
  const db = useSqliteDb(boardSchema)

  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({ statusCode: 400, statusMessage: '缺少任务 ID' })
  }

  const body = await readBody<Record<string, unknown>>(event)
  const patch: Parameters<typeof updateBoardItem>[2] = {}

  if (body?.title !== undefined) {
    if (typeof body.title !== 'string' || !body.title.trim()) {
      throw createError({ statusCode: 400, statusMessage: '任务标题不能为空' })
    }
    patch.title = body.title
  }

  if (body && 'project' in body) {
    if (body.project !== null && body.project !== undefined && typeof body.project !== 'string') {
      throw createError({ statusCode: 400, statusMessage: '项目名称格式无效' })
    }
    patch.project = typeof body.project === 'string' ? body.project : null
  }

  if (body && 'notes' in body) {
    if (body.notes !== null && body.notes !== undefined && typeof body.notes !== 'string') {
      throw createError({ statusCode: 400, statusMessage: '备注格式无效' })
    }
    patch.notes = typeof body.notes === 'string' ? body.notes : null
  }

  if (body?.priority !== undefined) {
    if (!isValidBoardPriority(body.priority)) {
      throw createError({ statusCode: 400, statusMessage: '无效的优先级值' })
    }
    patch.priority = body.priority as BoardPriority
  }

  if (body?.status !== undefined) {
    if (!isValidBoardStatus(body.status)) {
      throw createError({ statusCode: 400, statusMessage: '无效的任务状态' })
    }
    patch.status = body.status as BoardStatus
  }

  if (body?.isArchived !== undefined) {
    if (typeof body.isArchived !== 'boolean') {
      throw createError({ statusCode: 400, statusMessage: 'isArchived 必须为布尔值' })
    }
    patch.isArchived = body.isArchived
  }

  const item = await updateBoardItem(db, id, patch)
  if (!item) {
    throw createError({ statusCode: 404, statusMessage: '未找到对应看板任务' })
  }

  return { item }
})
