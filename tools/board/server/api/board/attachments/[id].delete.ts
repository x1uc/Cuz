import * as boardSchema from '../../../db/schema'
import { deleteBoardAttachment } from '../../../lib/engine'

export default defineEventHandler(async (event) => {
  await ensureSqlitePragmas()
  const db = useSqliteDb(boardSchema)

  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({ statusCode: 400, statusMessage: '缺少附件 ID' })
  }

  const deleted = await deleteBoardAttachment(db, id)
  if (!deleted) {
    throw createError({ statusCode: 404, statusMessage: '附件不存在' })
  }

  return { ok: true, id }
})
