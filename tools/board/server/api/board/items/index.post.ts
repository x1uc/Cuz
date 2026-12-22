import * as boardSchema from '../../../db/schema'
import type { BoardPriority, BoardStatus } from '../../../db/schema'
import {
  type BoardAttachmentInputFile,
  BoardValidationError,
  createBoardItem,
  isValidBoardPriority,
  isValidBoardStatus
} from '../../../lib/engine'

export default defineEventHandler(async (event) => {
  await ensureSqlitePragmas()
  const db = useSqliteDb(boardSchema)

  const contentType = getHeader(event, 'content-type') || ''
  let title = ''
  let project: string | null = null
  let notes: string | null = null
  let rawStatus: unknown
  let rawPriority: unknown
  const files: BoardAttachmentInputFile[] = []

  if (contentType.includes('multipart/form-data')) {
    const parts = await readMultipartFormData(event)
    if (!parts) {
      throw createError({ statusCode: 400, statusMessage: '表单数据为空' })
    }

    for (const part of parts) {
      if (part.filename !== undefined) {
        if (!part.filename && part.data.byteLength === 0) continue
        files.push({
          filename: part.filename || `image-${files.length + 1}.png`,
          data: part.data
        })
      } else if (part.name) {
        const value = part.data.toString('utf8')
        if (part.name === 'title') title = value.trim()
        else if (part.name === 'project') project = value.trim() || null
        else if (part.name === 'notes') notes = value
        else if (part.name === 'status' && value.trim()) rawStatus = value.trim()
        else if (part.name === 'priority' && value.trim()) rawPriority = value.trim()
      }
    }
  } else {
    const body = await readBody<Record<string, unknown>>(event)
    title = typeof body?.title === 'string' ? body.title.trim() : ''
    rawStatus = body?.status
    rawPriority = body?.priority
    if (body?.project !== undefined && body.project !== null && typeof body.project !== 'string') {
      throw createError({ statusCode: 400, statusMessage: '项目名称格式无效' })
    }
    project = typeof body?.project === 'string' ? body.project.trim() || null : null
    if (body?.notes !== undefined && body.notes !== null && typeof body.notes !== 'string') {
      throw createError({ statusCode: 400, statusMessage: '备注格式无效' })
    }
    notes = typeof body?.notes === 'string' ? body.notes : null
  }

  if (!title) {
    throw createError({ statusCode: 400, statusMessage: '请输入任务标题' })
  }

  let status: BoardStatus = 'todo'
  if (rawStatus !== undefined) {
    if (!isValidBoardStatus(rawStatus)) {
      throw createError({ statusCode: 400, statusMessage: '无效的任务状态' })
    }
    status = rawStatus
  }

  let priority: BoardPriority = 'medium'
  if (rawPriority !== undefined) {
    if (!isValidBoardPriority(rawPriority)) {
      throw createError({ statusCode: 400, statusMessage: '无效的优先级值' })
    }
    priority = rawPriority
  }

  try {
    const item = await createBoardItem(db, { title, project, notes, priority, status, files })
    setResponseStatus(event, 201)
    return { item }
  } catch (err) {
    if (err instanceof BoardValidationError) {
      throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    }
    throw err
  }
})
