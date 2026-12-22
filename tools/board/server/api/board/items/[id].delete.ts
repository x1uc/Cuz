import * as boardSchema from '../../../db/schema'
import { deleteBoardItem } from '../../../lib/engine'

export default defineEventHandler(async (event) => {
  await ensureSqlitePragmas()
  const db = useSqliteDb(boardSchema)

  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({ statusCode: 400, statusMessage: '缺少任务 ID' })
  }

  const deleted = await deleteBoardItem(db, id)
  if (!deleted) {
    throw createError({ statusCode: 404, statusMessage: '未找到对应看板任务' })
  }

  return { ok: true, id }
})
