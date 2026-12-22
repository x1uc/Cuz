import * as boardSchema from '../../../../db/schema'
import {
  addBoardAttachments,
  type BoardAttachmentInputFile,
  BoardValidationError
} from '../../../../lib/engine'

export default defineEventHandler(async (event) => {
  await ensureSqlitePragmas()
  const db = useSqliteDb(boardSchema)

  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({ statusCode: 400, statusMessage: '缺少任务 ID' })
  }

  const parts = await readMultipartFormData(event)
  if (!parts) {
    throw createError({ statusCode: 400, statusMessage: '请使用 multipart/form-data 上传图片' })
  }

  const files: BoardAttachmentInputFile[] = []
  for (const part of parts) {
    if (part.filename !== undefined) {
      if (!part.filename && part.data.byteLength === 0) continue
      files.push({
        filename: part.filename || `image-${files.length + 1}.png`,
        data: part.data
      })
    }
  }

  if (files.length === 0) {
    throw createError({ statusCode: 400, statusMessage: '请上传至少一张图片' })
  }

  try {
    const result = await addBoardAttachments(db, id, files)
    setResponseStatus(event, 201)
    return result
  } catch (err) {
    if (err instanceof BoardValidationError) {
      throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    }
    throw err
  }
})
