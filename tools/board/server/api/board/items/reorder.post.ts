import * as boardSchema from '../../../db/schema'
import { BoardValidationError, reorderBoardItems } from '../../../lib/engine'

export default defineEventHandler(async (event) => {
  await ensureSqlitePragmas()
  const db = useSqliteDb(boardSchema)

  const body = await readBody<{ orderedIds?: unknown }>(event)
  if (
    !Array.isArray(body?.orderedIds) ||
    body.orderedIds.length === 0 ||
    body.orderedIds.some((id) => typeof id !== 'string' || !id.trim())
  ) {
    throw createError({ statusCode: 400, statusMessage: '请提供有效的任务排序 ID 列表' })
  }

  try {
    const items = await reorderBoardItems(db, body.orderedIds as string[])
    return { items }
  } catch (err) {
    if (err instanceof BoardValidationError) {
      throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    }
    throw err
  }
})
